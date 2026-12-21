import { AgentVersionService } from "../agents/agent-version.service.js";
import { loadBuilderCatalog } from "./builder-catalog.js";
import { previewBuilderWorkflowDesign, parseBuilderWorkflowDesign } from "@orbit/runtime-contracts";
import { builderHistoryPage, builderSessionPage, builderSessionView } from "./builder-session-history.js";
import { validateBuilderProgress } from "./builder-run-state.js";
import { recordBuilderPlanChange } from "./builder-plan-changes.js";
import { aiPlanSources, manualPlanSources, validateOperationRequirements } from "./builder-plan-sources.js";
import { awaitBuilderRead } from "./builder-abort.js";
import { builderPendingHistory, validateBuilderMemoryResult } from "./builder-memory-state.js";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { normalizeAgentConfiguration, stableSerialize } from "@orbit/workflow-core";
import { type BuilderRunProgress, builderEndReason, builderModelBlockedReason, builderUndoTarget, builderPlanDiff, BUILDER_PLAN_FIELDS, type BuilderPlanSources, parseBuilderProfile, sameBuilderProfile, type BuilderProfile, AGENT_BUILDER_TURN_TIMEOUT_MS, BUILDER_RUNTIME_ERROR_CODES, parseBuilderOperations, type AgentBuilderOperation, type AgentBuilderTurn, agentBuilderPrompt, readAgentBuilderPrompt, parseAgentBuilderPlan, parseAgentBuilderResult, readAgentBuilderEvents, type AgentBuilderCatalog, type AgentBuilderEvent, type AgentBuilderPlan, type AgentBuilderSession, type AgentBuilderTurnResult } from "@orbit/runtime-contracts";
import { AgentProfileService, AgentRevisionConflictError, AgentSkillBindingValidationError } from "../agents/agent-profile.service.js";
import { LocalStoreService } from "../storage/local-store.service.js";
import { SkillRegistryService } from "../skills/skill-registry.service.js";
import { AgentProxyService } from "../runtime-connection/agent-proxy.service.js";

/** 搭建会话的产品错误；保持错误码可识别，不回显请求体。 */
export class AgentBuilderError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) { super(message); }
}
const KEY = "agent-builder-sessions";

/** 产品权威方案和历史：与普通聊天分开保存，所有写入检查 revision。 */
@Injectable()
export class AgentBuilderService {
  private readonly active = new Set<string>();
  private readonly running = new Map<string, { turnId: string; controller: AbortController }>();
  private recovery?: Promise<void>;
  constructor(
    @Inject(LocalStoreService) private readonly store: LocalStoreService,
    @Inject(AgentProfileService) private readonly agents: AgentProfileService,
    @Inject(SkillRegistryService) private readonly skills: Pick<SkillRegistryService, "listSkills">,
    @Optional() @Inject(AgentProxyService) private readonly proxy?: AgentProxyService,
    @Optional() @Inject(AgentVersionService) private readonly versions?: AgentVersionService,
  ) {}

  async list() { return (await this.page({ limit: 50 })).items; }
  /** 仅查询历史摘要，正文单独按完整回合分页。 */
  async page(query: Parameters<typeof builderSessionPage>[1] = {}) {
    await this.ready();
    try { return builderSessionPage(await this.store.readSection<AgentBuilderSession[]>(KEY, []), query); }
    catch (error) { throw new AgentBuilderError("BUILDER_INVALID", error instanceof Error ? error.message : "分页无效。"); }
  }
  async view(id: string) { return builderSessionView(await this.get(id)); }
  async history(id: string, query: { beforeId?: string; limit?: unknown }) {
    const session = await this.get(id);
    try { return builderHistoryPage(session, query); }
    catch (error) { throw new AgentBuilderError("BUILDER_INVALID", error instanceof Error ? error.message : "历史分页无效。"); }
  }
  /** 归档只读、删除可恢复；不会删除既有卡片。 */
  async lifecycle(id: string, revision: number, lifecycle: "active" | "archived" | "deleted") {
    this.ensureIdle(id); this.active.add(id);
    try {
      await this.ready();
      if (!["active", "archived", "deleted"].includes(lifecycle)) throw new AgentBuilderError("BUILDER_INVALID", "会话操作无效。");
      const sessions = await this.store.readSection<AgentBuilderSession[]>(KEY, []);
      const current = sessions.find(session => session.id === id);
      if (!current) throw new AgentBuilderError("BUILDER_NOT_FOUND", "搭建会话不存在。", 404);
      if (current.turns?.some(turn => turn.status === "running")) throw new AgentBuilderError("BUILDER_BUSY", "请先停止正在执行的回合。", 409);
      this.checkRevision(current, revision, true);
      return builderSessionView(await this.save({ ...current, lifecycle }, revision, undefined, true));
    } finally { this.active.delete(id); }
  }
  async get(id: string) {
    await this.ready();
    const session = (await this.store.readSection<AgentBuilderSession[]>(KEY, [])).find(item => item.id === id);
    if (!session || session.lifecycle === "deleted") throw new AgentBuilderError("BUILDER_NOT_FOUND", "搭建会话不存在或已删除。", 404);
    if (session.mode !== undefined && session.mode !== "agent" && session.mode !== "workflow") throw new AgentBuilderError("BUILDER_INVALID", "此搭建会话格式已停用。");
    return session;
  }
  async create(input: { modelId: string; agentId?: string; mode?: "agent" | "workflow" }, reservedId?: string) {
    await this.ready();
    if (typeof input?.modelId !== "string" || !input.modelId.trim() || input.modelId.length > 200) throw new AgentBuilderError("BUILDER_INVALID", "请选择规划模型。");
    if (input.mode !== undefined && !["agent", "workflow"].includes(input.mode)) throw new AgentBuilderError("BUILDER_INVALID", "搭建模式无效。");
    if (input.mode === "workflow" && input.agentId) throw new AgentBuilderError("BUILDER_INVALID", "流程设计不能覆盖已有 Agent。 ");
    const agent = input.agentId ? await this.agents.getAgent(input.agentId) : null;
    if (input.agentId && !agent) throw new AgentBuilderError("BUILDER_NOT_FOUND", "Agent 已不存在。", 404);
    const now = Date.now();
    const prompt = agent?.systemPrompt ?? "";
    const promptParts = readAgentBuilderPrompt(prompt);
    const plan: AgentBuilderPlan = { name: agent?.name ?? "", description: agent?.description ?? "", ...promptParts, modelId: agent?.configuration?.modelId || input.modelId, skillIds: agent?.skillIds ?? [] };
    // 既有超长职责不截断，明确阻断，避免编辑时静默丢失用户配置。
    parseAgentBuilderPlan(plan);
    const planSources: BuilderPlanSources = {};
    // 仅能证明来自已有卡片，不能追认是谁最初编写；默认运行模型也不算用户要求。
    if (agent) for (const field of BUILDER_PLAN_FIELDS) {
      if (field !== "modelId" || agent.configuration?.modelId) planSources[field] = { kind: "existing", revision: 0, at: now };
    }
    const session: AgentBuilderSession = { ...(input.mode === "workflow" ? { mode: "workflow" as const } : {}), id: reservedId ?? randomUUID(), title: agent ? `调整 ${agent.name}` : input.mode === "workflow" ? "新 Workflow 设计" : "新 Agent 设计", revision: 0, modelId: input.modelId, plan, planSources, messages: [], operations: [], agentId: agent?.id ?? randomUUID(), ...(agent ? { agentRevision: agent.revision, appliedPlan: structuredClone(plan) } : {}), createdAt: now, updatedAt: now };
    await this.store.updateSection<AgentBuilderSession[]>(KEY, [], sessions => { if (sessions.some(item => item.id === session.id)) throw new AgentBuilderError("BUILDER_CONFLICT", "设计会话已经存在。", 409); return [session, ...sessions]; });
    return session;
  }
  async catalog(signal?: AbortSignal) { return loadBuilderCatalog(this.skills, this.proxy, this.versions, signal); }
  /** 读取部署的真实身份与 Skill 元数据，不产生模型调用。 */
  async profile() {
    if (!this.proxy) throw new AgentBuilderError("BUILDER_UNAVAILABLE", "搭建运行服务未连接。", 502);
    const result = await this.proxy.proxyJson({ method: "GET", pathname: "/agent-builder/profile" });
    if (!result.ok || result.status >= 400) throw new AgentBuilderError("BUILDER_PROFILE_INVALID", "无法读取配置助手版本，请检查运行服务。", 502);
    try { return parseBuilderProfile(result.body); }
    catch { throw new AgentBuilderError("BUILDER_PROFILE_INVALID", "配置助手版本元数据无效。", 502); }
  }
  /** 明确采用当前部署版本；只更新版本轨道，不改写历史、记忆或方案。 */
  async adoptProfile(id: string, revision: number, fingerprint: string) {
    this.ensureIdle(id); this.active.add(id);
    try {
      const current = await this.get(id);
      this.checkRevision(current, revision);
      const next = await this.profile();
      if (fingerprint !== next.fingerprint) throw new AgentBuilderError("BUILDER_PROFILE_CHANGED", "配置助手版本再次变化，请刷新后重新确认。", 409);
      if (current.profile && sameBuilderProfile(current.profile, next)) return current;
      return await this.save({ ...current, profile: next, profileChanges: [...(current.profileChanges ?? []), { at: Date.now(), revision: current.revision + 1, previous: current.profile, next }] }, revision);
    } finally { this.active.delete(id); }
  }
  async updatePlan(id: string, revision: number, value: unknown) {
    this.ensureIdle(id);
    this.active.add(id);
    try {
      const current = await this.get(id);
      this.checkRevision(current, revision);
      const plan = await this.validate(value);
      const planSources = manualPlanSources(current.plan, plan, current.planSources, revision + 1, Date.now());
      return await this.save({ ...current, plan, planSources, planChanges: recordBuilderPlanChange(current, plan, planSources, { kind: "manual" }), title: plan.name || current.title }, revision);
    } finally { this.active.delete(id); }
  }
  /** 以新修订撤销最近一次方案修改，不改写对话、Memory 或已保存卡片。 */
  async undoPlan(id: string, revision: number, changeId: string) {
    this.ensureIdle(id); this.active.add(id);
    try {
      const current = await this.get(id);
      this.checkRevision(current, revision);
      if (current.turns?.some(turn => turn.status === "running")) throw new AgentBuilderError("BUILDER_BUSY", "本会话正在执行，请停止或等待完成。", 409);
      const target = builderUndoTarget(current.planChanges);
      if (!target || target.id !== changeId || builderPlanDiff(current.plan, target.after).length) throw new AgentBuilderError("BUILDER_UNDO_UNAVAILABLE", "只能撤销最近一项尚未撤销的方案修改，请刷新后检查。", 409);
      // 目标模型/技能可能已下线，仍走现有产品校验，不恢复为不可用配置。
      const plan = await this.validate(target.before);
      return await this.save({ ...current, plan, planSources: target.sourcesBefore,
        planChanges: recordBuilderPlanChange(current, plan, target.sourcesBefore, { kind: "undo", revertedChangeId: target.id }),
        title: plan.name || "Agent 设计",
      }, revision);
    } finally { this.active.delete(id); }
  }
  /** 查询回合而不将失败/取消信息注入模型成功历史。 */
  async getTurn(id: string, turnId: string) {
    const turn = (await this.get(id)).turns?.find(turn => turn.id === turnId);
    if (!turn) throw new AgentBuilderError("BUILDER_TURN_NOT_FOUND", "搭建回合不存在。", 404);
    return turn;
  }
  /** 停止是幂等操作；已提交或已中断的回合不回滚。 */
  async cancelTurn(id: string, turnId: string) {
    const turn = await this.getTurn(id, turnId);
    const running = this.running.get(id);
    if (turn.status === "running" && running?.turnId === turnId) running.controller.abort();
    return turn;
  }
  async turn(id: string, input: { revision: number; modelId: string; message: string; turnId: string }, emit: (event: AgentBuilderEvent) => void, signal: AbortSignal, executionBudget?: import("@orbit/runtime-contracts").AgentBuilderTurnInput["executionBudget"], delegatedGoal?: string) {
    this.ensureIdle(id);
    this.active.add(id);
    const controller = new AbortController();
    const executionSignal = AbortSignal.any([signal, controller.signal]);
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started: AgentBuilderTurn | undefined;
    let failureCode = "BUILDER_EXECUTION_FAILED";
    try {
      let current = await this.get(id);
      if (!input || typeof input.message !== "string" || !input.message.trim() || input.message.length > 4000 || typeof input.modelId !== "string" || !input.modelId || input.modelId.length > 200 || typeof input.turnId !== "string" || !/^[\w-]{1,80}$/.test(input.turnId)) throw new AgentBuilderError("BUILDER_INVALID", "请输入有效的搭建需求。");
      executionSignal.throwIfAborted();
      const requestFingerprint = createHash("sha256").update(JSON.stringify({ modelId: input.modelId, message: input.message.trim() })).digest("hex");
      const previous = current.turns?.find(turn => turn.id === input.turnId);
      if (previous) {
        if (previous.requestFingerprint !== requestFingerprint) throw new AgentBuilderError("BUILDER_CONFLICT", "该请求已用于其他参数，请重新发送。", 409);
        emit({ type: "turn", turn: previous });
        if (previous.status !== "succeeded") throw new AgentBuilderError("BUILDER_TURN_FINISHED", "该回合已有记录；请查看状态，有意重试时使用新请求。", 409);
        emit({ type: "session", session: builderSessionView(current) }); return;
      }
      // 兼容旧成功历史：只允许 user 消息回放，助手消息 ID 不可被当作新请求。
      const legacy = current.messages.find(message => message.id === input.turnId && message.role === "user");
      if (legacy) {
        if (legacy.content !== input.message.trim()) throw new AgentBuilderError("BUILDER_CONFLICT", "该请求已用于其他消息，请重新发送。", 409);
        emit({ type: "session", session: builderSessionView(current) }); return;
      }
      if (current.messages.some(message => message.id === input.turnId || message.id === `${input.turnId}-reply`)) throw new AgentBuilderError("BUILDER_CONFLICT", "请求标识与历史消息冲突。", 409);
      this.checkRevision(current, input.revision);
      const turn: AgentBuilderTurn = { id: input.turnId, sessionId: id, modelId: input.modelId, requestFingerprint, baseRevision: current.revision, status: "running", startedAt: Date.now(), operations: [] };
      current = await this.recordStart(current, turn);
      started = turn;
      this.running.set(id, { turnId: turn.id, controller });
      timer = setTimeout(() => { timedOut = true; controller.abort(); }, AGENT_BUILDER_TURN_TIMEOUT_MS);
      emit({ type: "turn", turn });
      const catalog = await this.catalog(executionSignal);
      executionSignal.throwIfAborted();
      const selectedModel = catalog.models.find(model => model.reference === input.modelId);
      if (!selectedModel) throw new AgentBuilderError("BUILDER_INVALID", "规划模型已不可用，请重新选择。");
      const blockedModel = builderModelBlockedReason(selectedModel.capabilities);
      if (blockedModel) throw new AgentBuilderError("BUILDER_MODEL_UNAVAILABLE", blockedModel);
      const payload = { delegatedGoal, executionBudget, mode: current.mode, workflowDesign: current.workflowDesign, sessionId: id, turnId: input.turnId, modelId: input.modelId, message: input.message.trim(), sessionRevision: current.revision, memory: current.memory, plan: current.plan, planSources: current.planSources, history: builderPendingHistory(current), catalog: current.mode === "workflow" ? catalog : { models: catalog.models, skills: catalog.skills }, expectedProfile: current.profile, requireProfileReview: !current.profile && current.messages.length > 0 };
      if (JSON.stringify(payload).length > 1_000_000) throw new AgentBuilderError("BUILDER_CONTEXT_LIMIT", "待归纳历史超过传输大小保护，完整记录仍保留；请分开整理设计。");
      if (!this.proxy) throw new AgentBuilderError("BUILDER_UNAVAILABLE", "搭建运行服务未连接。", 502);
      const response = await awaitBuilderRead(this.proxy.builderTurnStream(payload, executionSignal), executionSignal);
      if (!response.ok || !response.body) throw new AgentBuilderError("BUILDER_UNAVAILABLE", "搭建服务未返回有效响应。", 502);
      let result: AgentBuilderTurnResult | undefined;
      const streamed: AgentBuilderOperation[] = [];
      let observedProfile: BuilderProfile | undefined;
      failureCode = "BUILDER_RESULT_INVALID";
      for await (const event of readAgentBuilderEvents(response.body, executionSignal)) {
        executionSignal.throwIfAborted();
        if (event.type === "profile") {
          if (observedProfile) throw new AgentBuilderError("BUILDER_PROFILE_INVALID", "搭建服务重复声明身份版本。", 502);
          observedProfile = event.profile;
          await this.recordProfile(id, turn.id, observedProfile);
          turn.profile = observedProfile;
          emit(event);
          if (payload.requireProfileReview || (current.profile && !sameBuilderProfile(current.profile, observedProfile))) throw new AgentBuilderError("BUILDER_PROFILE_CHANGED", "请确认采用当前身份与 Skill 版本后再继续。", 409);
          continue;
        }
        if (event.type !== "error" && !observedProfile) throw new AgentBuilderError("BUILDER_PROFILE_INVALID", "搭建服务未声明实际身份版本，本轮未保存。", 502);
        if (event.type === "progress") {
          if (result) throw new AgentBuilderError("BUILDER_RESULT_INVALID", "结果之后出现了运行统计。", 502);
          try { turn.progress = validateBuilderProgress(event.progress, turn.progress); }
          catch { throw new AgentBuilderError("BUILDER_RESULT_INVALID", "运行统计无效，本轮未保存。", 502); }
          try { await this.recordProgress(id, turn.id, turn.progress); }
          catch (error) {
            if (error instanceof AgentBuilderError) throw error;
            throw new AgentBuilderError("BUILDER_SAVE_FAILED", "运行统计无法保存，本轮方案未提交。", 500);
          }
          emit(event); continue;
        }
        if (event.type === "result") {
          if (result) throw new AgentBuilderError("BUILDER_RESULT_INVALID", "搭建服务重复返回结果。", 502);
          result = event.result;
        } else if (event.type === "error") throw new AgentBuilderError(BUILDER_RUNTIME_ERROR_CODES.some(code => code === event.code) ? event.code! : "BUILDER_MODEL_FAILED", event.message, 502);
        else if (event.type === "operation") {
          if (result) throw new AgentBuilderError("BUILDER_RESULT_INVALID", "运行结果之后出现了工具操作。", 502);
          if (event.operation.call && event.operation.call.turnId !== input.turnId) throw new AgentBuilderError("BUILDER_RESULT_INVALID", "工具调用来自其他回合。", 502);
          try { validateOperationRequirements(event.operation, input.turnId, input.message.trim()); }
          catch { throw new AgentBuilderError("BUILDER_SOURCE_INVALID", "方案引用缺少本轮用户原文依据，本轮未保存。", 502); }
          streamed.push(event.operation); parseBuilderOperations(streamed);
          try { await this.recordOperation(id, turn.id, streamed); }
          catch (error) {
            if (error instanceof AgentBuilderError) throw error;
            throw new AgentBuilderError("BUILDER_SAVE_FAILED", "工具操作记录无法保存，本轮方案未提交。", 500);
          }
          emit(event);
        } else if (event.type === "text") emit(event);
        else throw new AgentBuilderError("BUILDER_RESULT_INVALID", "搭建运行服务返回了非运行事件。", 502);
      }
      executionSignal.throwIfAborted();
      if (!result) throw new AgentBuilderError("BUILDER_MODEL_FAILED", "本轮设计未完整返回。", 502);
      result = parseAgentBuilderResult(result);
      if (!observedProfile || !result.profile || !sameBuilderProfile(observedProfile, result.profile)
        || result.skillVersion !== `${observedProfile.skill.id}@${observedProfile.skill.version}`) throw new AgentBuilderError("BUILDER_PROFILE_INVALID", "执行版本与结果不一致，本轮未保存。", 502);
      if (result.operations.some(operation => operation.call) || streamed.some(operation => operation.call)) {
        if (result.operations.some(operation => !operation.call || operation.call.turnId !== input.turnId)
          || stableSerialize(result.operations) !== stableSerialize(streamed)) throw new AgentBuilderError("BUILDER_RESULT_INVALID", "最终操作与实际工具事件不一致，方案未保存。", 502);
      }
      if (turn.progress || result.progress) {
        if (!turn.progress || !result.progress || stableSerialize(turn.progress) !== stableSerialize(result.progress)
          || result.progress.generation.calls < 1 || result.progress.generation.completedCalls !== result.progress.generation.calls
          || result.progress.summary.completedCalls !== result.progress.summary.calls
          || result.progress.summary.calls !== result.contextSnapshot?.summaryCalls
          || result.progress.contextWindowTokens !== result.contextSnapshot?.contextWindowTokens) throw new AgentBuilderError("BUILDER_RESULT_INVALID", "最终运行统计与执行记录不一致，本轮未保存。", 502);
      }
      let workflowDesign = current.workflowDesign;
      if (result.workflowDesign) {
        if (current.mode !== "workflow") throw new AgentBuilderError("BUILDER_RESULT_INVALID", "Agent 会话不能写入流程设计。", 502);
        workflowDesign = parseBuilderWorkflowDesign(result.workflowDesign);
        if (!previewBuilderWorkflowDesign(workflowDesign, catalog.agents).ok) throw new AgentBuilderError("BUILDER_RESULT_INVALID", "流程设计未通过产品图校验。", 502);
        if (stableSerialize(workflowDesign) !== stableSerialize(current.workflowDesign ?? null) && !streamed.some(operation => operation.tool === "update_workflow_design" && operation.status === "succeeded")) throw new AgentBuilderError("BUILDER_RESULT_INVALID", "流程变化缺少真实工具记录。", 502);
        for (const role of workflowDesign.roles) {
          if (role.agentVersionId && !catalog.agents?.some(agent => agent.agentVersionId === role.agentVersionId)) throw new AgentBuilderError("BUILDER_RESULT_INVALID", "角色版本已不可用。", 502);
          if (role.plan) await this.validate(role.plan, executionSignal);
        }
      }
      const contextState = validateBuilderMemoryResult(current, result);
      const plan = await this.validate(result.plan, executionSignal);
      executionSignal.throwIfAborted();
      let planSources: BuilderPlanSources;
      try { planSources = aiPlanSources(current.plan, plan, current.planSources, result.operations, { turnId: input.turnId, message: input.message.trim(), revision: current.revision + 1, at: Date.now() }); }
      catch { throw new AgentBuilderError("BUILDER_SOURCE_INVALID", "方案引用无效，本轮未保存。", 502); }
      const succeeded: AgentBuilderTurn = { ...turn, status: "succeeded", endReason: "completed", operations: result.operations, finishedAt: Math.max(Date.now(), turn.startedAt), committedRevision: current.revision + 1 };
      failureCode = "BUILDER_SAVE_FAILED";
      const session = await this.save({ ...current, ...(workflowDesign ? { workflowDesign } : {}), ...contextState, profile: observedProfile, plan, planSources, planChanges: recordBuilderPlanChange(current, plan, planSources, { kind: "ai", turnId: input.turnId }), modelId: input.modelId, title: workflowDesign?.draft.name || plan.name || input.message.trim().slice(0, 36), turns: current.turns!.map(item => item.id === turn.id ? succeeded : item), messages: [...current.messages, { id: input.turnId, role: "user", content: input.message.trim(), at: Date.now() }, { id: `${input.turnId}-reply`, role: "assistant", content: result.text, at: Date.now(), operations: result.operations, skillVersion: result.skillVersion, profile: observedProfile, planBefore: current.plan, planAfter: plan, planSourcesBefore: current.planSources, planSourcesAfter: planSources, contextSnapshot: contextState.contextSnapshot }], operations: result.operations }, current.revision, turn.id);
      // 提交后即为成功；网络回传失败不能将已提交状态改成 failed。
      started = undefined;
      emit({ type: "turn", turn: succeeded });
      emit({ type: "session", session: builderSessionView(session) });
    } catch (error) {
      let failure = error;
      if (started) {
        const code = timedOut ? "BUILDER_TIMEOUT" : executionSignal.aborted ? "BUILDER_CANCELLED" : error instanceof AgentBuilderError ? error.code : failureCode;
        const status = timedOut ? "failed" : executionSignal.aborted ? "cancelled" : "failed";
        const message = timedOut ? "本轮搭建超时，原方案仍保留。" : status === "cancelled" ? "本轮已取消，原方案仍保留。" : "本轮未完成，原方案仍保留；请查看错误码后重试。";
        const terminal = await this.recordFailure(id, started.id, status, { code, message });
        emit({ type: "turn", turn: terminal });
        if (executionSignal.aborted || !(error instanceof AgentBuilderError)) failure = new AgentBuilderError(code, message, status === "cancelled" ? 409 : timedOut ? 504 : 502);
      }
      throw failure;
    } finally { if (timer) clearTimeout(timer); this.running.delete(id); this.active.delete(id); }
  }
  async apply(id: string, revision: number) {
    this.ensureIdle(id);
    this.active.add(id);
    try {
      const session = await this.get(id);
      this.checkRevision(session, revision);
      if (session.mode === "workflow") throw new AgentBuilderError("BUILDER_INVALID", "流程设计需使用生成 Workflow 草稿操作。");
      const plan = await this.validate(session.plan);
      if (!plan.name || !plan.systemPrompt || !plan.modelId) throw new AgentBuilderError("BUILDER_INVALID", "请先完善名称、职责与运行模型。");
      const bindings = (await this.skills.listSkills()).filter(skill => plan.skillIds.includes(skill.id) && skill.installed).map(skill => ({ skillId: skill.id, version: skill.installedVersion || skill.version, sourceType: skill.sourceType, registrySource: skill.registrySource }));
      if (bindings.length !== plan.skillIds.length) throw new AgentBuilderError("BUILDER_INVALID", "Skill 安装状态已变化，请重新加载目录并检查方案。");
      const existing = await this.agents.getAgent(session.agentId);
      const desired = { name: plan.name, description: plan.description, systemPrompt: agentBuilderPrompt(plan), skillIds: plan.skillIds, skills: bindings, configuration: { ...normalizeAgentConfiguration(existing?.configuration), modelId: plan.modelId } };
      const matches = existing && existing.name === desired.name && existing.description === desired.description && existing.systemPrompt === desired.systemPrompt && stableSerialize(existing.skills) === stableSerialize(bindings) && existing.configuration?.modelId === plan.modelId;
      if (session.agentRevision !== undefined && existing?.revision !== session.agentRevision && !matches) throw new AgentBuilderError("BUILDER_CONFLICT", "卡片已在其他位置修改，请重新从该卡片开启搭建会话。当前方案仍保留。", 409);
      // 新卡片使用会话预留 ID，写入成功但会话保存中断时可识别已完成操作。
      if (session.agentRevision === undefined && existing && !matches) throw new AgentBuilderError("BUILDER_CONFLICT", "卡片状态已变化，请重新读取。", 409);
      const saved = matches ? existing : existing ? await this.agents.updateAgent(existing.id, { ...desired, revision: existing.revision }) : await this.agents.createAgent(desired, session.agentId);
      if (!saved) throw new AgentBuilderError("BUILDER_NOT_FOUND", "Agent 已不存在。", 404);
      return await this.save({ ...session, agentRevision: saved.revision, appliedPlan: structuredClone(plan) }, session.revision);
    } catch (error) {
      if (error instanceof AgentRevisionConflictError) throw new AgentBuilderError("BUILDER_CONFLICT", "卡片已被其他请求修改，请重新从该卡片开启搭建会话。当前方案仍保留。", 409);
      if (error instanceof AgentSkillBindingValidationError) throw new AgentBuilderError("BUILDER_INVALID", "Skill 安装状态已变化，请重新加载目录并检查方案。");
      throw error;
    } finally { this.active.delete(id); }
  }
  /** 产品操作持有会话锁，异步操作后再次检查修订；模型无权调用此边界。 */
  async editSession(id: string, revision: number, work: (current: AgentBuilderSession) => Promise<AgentBuilderSession>) {
    this.ensureIdle(id); this.active.add(id);
    try { const current = await this.get(id); this.checkRevision(current, revision); return await this.save(await work(current), revision); }
    finally { this.active.delete(id); }
  }
  private async validate(value: unknown, signal?: AbortSignal) {
    let plan: AgentBuilderPlan;
    try { plan = parseAgentBuilderPlan(value); } catch (error) { throw new AgentBuilderError("BUILDER_INVALID", error instanceof Error ? error.message : "Agent 方案无效。"); }
    const catalog = await this.catalog(signal);
    if (this.proxy && plan.modelId && !catalog.models.some(model => model.reference === plan.modelId)) throw new AgentBuilderError("BUILDER_INVALID", "运行模型已不可用。");
    if (plan.skillIds.some(id => !catalog.skills.some(skill => skill.id === id))) throw new AgentBuilderError("BUILDER_INVALID", "所选 Skill 不存在或尚未安装。");
    return plan;
  }
  /** 本地单 BFF 首次访问时恢复终态；不在 SaaS 模块装配时访问无租户存储。 */
  private ready() {
    if (!this.recovery) {
      this.recovery = this.store.updateSection<AgentBuilderSession[]>(KEY, [], sessions => sessions.map(session => ({
        ...session,
        ...(session.turns ? { turns: session.turns.map(turn => turn.status === "running" ? {
          ...turn, endReason: "interrupted" as const, status: "interrupted" as const, finishedAt: Math.max(Date.now(), turn.startedAt),
          error: { code: "BUILDER_INTERRUPTED", message: "服务已重启，本轮中断；原方案仍保留，请主动重试。" },
        } : turn) } : {}),
      }))).then(() => undefined).catch(error => { this.recovery = undefined; throw error; });
    }
    return this.recovery;
  }
  private async recordStart(session: AgentBuilderSession, turn: AgentBuilderTurn) {
    let started!: AgentBuilderSession;
    await this.store.updateSection<AgentBuilderSession[]>(KEY, [], sessions => sessions.map(current => {
      if (current.id !== session.id) return current;
      this.checkRevision(current, session.revision);
      if (current.turns?.some(item => item.status === "running" || item.id === turn.id)) throw new AgentBuilderError("BUILDER_BUSY", "本会话已有回合记录，请重新读取。", 409);
      started = { ...current, turns: [...(current.turns ?? []), turn] };
      return started;
    }));
    if (!started) throw new AgentBuilderError("BUILDER_NOT_FOUND", "搭建会话不存在。", 404);
    return started;
  }
  private async recordProfile(id: string, turnId: string, profile: BuilderProfile) {
    await this.store.updateSection<AgentBuilderSession[]>(KEY, [], sessions => sessions.map(session => session.id !== id ? session : { ...session, turns: session.turns?.map(turn => {
      if (turn.id !== turnId) return turn;
      if (turn.status !== "running") throw new AgentBuilderError("BUILDER_TURN_INTERRUPTED", "本回合已中断。", 409);
      return { ...turn, profile };
    }) }));
  }
  private async recordProgress(id: string, turnId: string, progress: BuilderRunProgress) {
    await this.store.updateSection<AgentBuilderSession[]>(KEY, [], sessions => sessions.map(session => session.id !== id ? session : { ...session, turns: session.turns?.map(turn => {
      if (turn.id !== turnId) return turn;
      if (turn.status !== "running") throw new AgentBuilderError("BUILDER_TURN_INTERRUPTED", "本回合已中断，统计未保存。", 409);
      return { ...turn, progress };
    }) }));
  }
  private async recordOperation(id: string, turnId: string, operations: AgentBuilderOperation[]) {
    await this.store.updateSection<AgentBuilderSession[]>(KEY, [], sessions => sessions.map(session => session.id !== id ? session : { ...session, turns: session.turns?.map(turn => {
      if (turn.id !== turnId) return turn;
      if (turn.status !== "running") throw new AgentBuilderError("BUILDER_TURN_INTERRUPTED", "本回合已中断，操作未保存。", 409);
      return { ...turn, operations: structuredClone(operations) };
    }) }));
  }
  private async recordFailure(id: string, turnId: string, status: "failed" | "cancelled", error: { code: string; message: string }) {
    let terminal!: AgentBuilderTurn;
    await this.store.updateSection<AgentBuilderSession[]>(KEY, [], sessions => sessions.map(session => session.id !== id ? session : { ...session, turns: session.turns?.map(turn => {
      if (turn.id !== turnId) return turn;
      terminal = turn.status !== "running" ? turn : { ...turn, status, endReason: builderEndReason(status, error.code), finishedAt: Math.max(Date.now(), turn.startedAt), error };
      return terminal;
    }) }));
    if (!terminal) throw new AgentBuilderError("BUILDER_SAVE_FAILED", "回合结束状态无法保存，请重新加载检查。", 500);
    return terminal;
  }
  private ensureIdle(id: string) { if (this.active.has(id)) throw new AgentBuilderError("BUILDER_BUSY", "本会话仍有操作进行中，请停止或等待完成。", 409); }
  private checkRevision(session: AgentBuilderSession, revision: number, allowInactive = false) { if (!allowInactive && session.lifecycle && session.lifecycle !== "active") throw new AgentBuilderError("BUILDER_READ_ONLY", "会话已归档，请恢复后继续编辑。", 409); if (!Number.isSafeInteger(revision) || session.revision !== revision) throw new AgentBuilderError("BUILDER_CONFLICT", "搭建方案已更新，请重新加载会话。", 409); }
  private async save(session: AgentBuilderSession, revision: number, turnId?: string, allowInactive = false) {
    let saved!: AgentBuilderSession;
    await this.store.updateSection<AgentBuilderSession[]>(KEY, [], sessions => sessions.map(current => {
      if (current.id !== session.id) return current;
      this.checkRevision(current, revision, allowInactive);
      if (turnId && current.turns?.find(turn => turn.id === turnId)?.status !== "running") throw new AgentBuilderError("BUILDER_TURN_INTERRUPTED", "本回合已中断，迟到结果未保存。", 409);
      saved = { ...session, revision: current.revision + 1, updatedAt: Date.now() };
      return saved;
    }));
    if (!saved) throw new AgentBuilderError("BUILDER_NOT_FOUND", "搭建会话不存在。", 404);
    return saved;
  }
}
