import { createBuilderWorkflowTool } from "./builder-workflow-tool.js";
import { referencedWorkflowAgents, serialWorkflowToolSchema } from "./builder-serial-workflow.js";
import type { BuilderWorkflowDesign } from "@orbit/runtime-contracts";
import { BuilderRun } from "./builder-run.js";
import { BUILDER_RUN_LIMITS, BUILDER_WORKFLOW_NODE_TYPES } from "@orbit/runtime-contracts";
import { loadBuilderProfile } from "./builder-profile.js";
import { BuilderOperations } from "./builder-operations.js";
import { BuilderRuntimeError } from "./builder-runtime-error.js";
import { standardSchemaToJSONSchema, toStandardSchema } from "@mastra/core/schema";
import type { Processor } from "@mastra/core/processors";
import { prepareBuilderContext, builderTokens, builderContextWindow } from "./builder-context.js";
import { summarizeBuilderHistory } from "./builder-summary.js";
import { BuilderTextRedactor } from "./builder-text-redactor.js";
import { redactMastraBoundaryValue } from "../adapters/redaction.js";
import { randomUUID } from "node:crypto";
import { createTool } from "@mastra/core/tools";
import type { Mastra } from "@mastra/core/mastra";
import type { MastraMemory } from "@mastra/core/memory";
import { z } from "zod";
import { builderModelBlockedReason, BUILDER_PLAN_FIELDS, sameBuilderProfile, parseAgentBuilderPlan, type AgentInputMessage, type AgentBuilderEvent, type AgentBuilderTurnInput, type AgentBuilderTurnResult } from "@orbit/runtime-contracts";
import { ModelCatalog } from "../models/model-catalog.js";
import { MastraAgentDefinitionRegistry } from "../agents/definition-registry.js";
import { OrbitMastraAgentExecutionResolver } from "../agents/execution-resolver.js";
import { ModelPolicyService, type ModelPolicyServiceLike } from "../../services/model-policy-service.js";

/** 主 Agent 的受控配置工具；只改变本轮方案，不直接写入用户卡片。 */
export class MastraAgentBuilderAdapter {
  constructor(private readonly options: { mastra: Mastra; memory?: MastraMemory; catalog?: ModelCatalog; policy?: ModelPolicyServiceLike }) {}

  /** 返回当前部署的方法元数据，不调用模型。 */
  profile() {
    try { return loadBuilderProfile().profile; }
    catch { throw new BuilderRuntimeError("BUILDER_PROFILE_INVALID", "配置助手身份或 Skill 加载失败，请检查部署文件。"); }
  }

  async turn(input: AgentBuilderTurnInput, emit: (event: AgentBuilderEvent) => void, signal: AbortSignal): Promise<AgentBuilderTurnResult> {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), BUILDER_RUN_LIMITS.timeoutMs);
    const executionSignal = AbortSignal.any([signal, timeout.signal]);
    try { return await this.execute(input, emit, executionSignal); }
    catch (error) {
      if (timeout.signal.aborted) throw new BuilderRuntimeError("BUILDER_TIMEOUT", "本轮搭建超过总执行时限，方案未保存。");
      throw error;
    } finally { clearTimeout(timer); }
  }
  private async execute(input: AgentBuilderTurnInput, emit: (event: AgentBuilderEvent) => void, signal: AbortSignal): Promise<AgentBuilderTurnResult> {
    if (!input || !input.sessionId || !input.turnId || !input.modelId || typeof input.message !== "string" || !input.message.trim() || input.message.length > 4000 || !Array.isArray(input.history) || !Array.isArray(input.catalog?.models) || !Array.isArray(input.catalog?.skills) || JSON.stringify(input).length > 1_000_000) throw new Error("搭建上下文无效或过长，请开启新的搭建会话。");
    if (input.delegatedGoal !== undefined && (typeof input.delegatedGoal !== "string" || input.delegatedGoal.length > 4000)) throw new BuilderRuntimeError("BUILDER_CONTEXT_LIMIT", "协调目标过长。 ");
    const budget = input.executionBudget ?? BUILDER_RUN_LIMITS;
    for (const key of ["maxModelCalls", "maxReservedTokens", "maxToolCalls"] as const) if (!Number.isSafeInteger(budget[key]) || budget[key] < 1 || budget[key] > BUILDER_RUN_LIMITS[key]) throw new BuilderRuntimeError("BUILDER_RESOURCE_LIMIT", "父任务剩余额度无效。");
    let plan = parseAgentBuilderPlan(input.plan);
    let workflowDesign: BuilderWorkflowDesign | undefined = input.workflowDesign;
    const secrets: string[] = [];
    const workflowMode = input.mode === "workflow";
    const knownVersions = workflowMode && !workflowDesign ? referencedWorkflowAgents(input.message, input.catalog.agents) : [];
    let serialCandidate = false, fullGraphRequested = false;
    const journal = new BuilderOperations(input.turnId, emit, signal, secrets, workflowMode
      ? ["read_builder_catalog", "read_workflow_components", "update_workflow_design"]
      : ["read_builder_catalog", "read_agent_plan", "update_agent_plan"], budget.maxToolCalls);
    const operations = journal.operations;
    const tools = {
      ...(workflowMode ? {
        update_workflow_design: createBuilderWorkflowTool(journal, input.catalog, (design, serial) => {
          workflowDesign = design;
          serialCandidate = serial;
        }, knownVersions),
        read_workflow_components: createTool({ id: "read_workflow_components", description: "读取组件配置和端口。固定角色依次执行并在末尾人工审批可直接提交串行方案。确实需要完整图且只读取串行组件时才传 fullGraph:true。", inputSchema: z.object({
          types: z.array(z.enum(BUILDER_WORKFLOW_NODE_TYPES)).min(1).max(BUILDER_WORKFLOW_NODE_TYPES.length),
          fullGraph: z.boolean().optional(),
        }).strict(), execute: async ({ types, fullGraph }, context) => {
          const callId = journal.begin(context.agent?.toolCallId);
          if (fullGraph || types.some(type => !["start", "agent", "human-approval", "end"].includes(type))) fullGraphRequested = true;
          journal.finish(callId, { tool: "read_workflow_components", status: "succeeded", detail: `已读取 ${types.join("、")} 组件契约`, fields: [] });
          return input.catalog.workflowNodes?.filter(node => types.some(type => type === node.type)) ?? [];
        } }),
      } : {}),
      read_builder_catalog: createTool({ id: "read_builder_catalog", description: "查找尚未核对的模型、Skill 或固定 Agent 版本。当前对话中已核对的版本直接引用。", inputSchema: z.object({ search: z.string().max(100).optional() }).strict(), execute: async ({ search }, context) => {
        const callId = journal.begin(context.agent?.toolCallId); journal.finish(callId, { tool: "read_builder_catalog", status: "succeeded", detail: search ? "已检索已有 Agent 固定版本" : "已读取模型、技能与已有 Agent 目录", fields: [] });
        const keyword = search?.trim().toLocaleLowerCase();
        const { workflowNodes: _workflowNodes, ...directory } = input.catalog;
        const agents = input.catalog.agents?.filter(agent => !keyword || `${agent.name} ${agent.description}`.toLocaleLowerCase().includes(keyword));
        if (!workflowMode) return { ...directory, agents };
        return { models: directory.models.map(({ reference, name }) => ({ reference, name })), skills: directory.skills,
          agents: agents?.map(({ agentVersionId, name, description, version, outputSchema }) => ({ agentVersionId, name, description, version, outputSchema })) };
      } }),
      ...(!workflowMode ? { read_agent_plan: createTool({ id: "read_agent_plan", description: "读取当前单 Agent 方案，修改前以它为准。", inputSchema: z.object({}).strict(), execute: async (_args, context) => {
        const callId = journal.begin(context.agent?.toolCallId); journal.finish(callId, { tool: "read_agent_plan", status: "succeeded", detail: "已读取当前 Agent 方案", fields: [] }); return plan;
      } }),
      update_agent_plan: createTool({ id: "update_agent_plan", description: "只更新明确需要修改的方案字段，其他字段保留。不会创建、发布或运行 Agent。", inputSchema: z.object({
        name: z.string().max(36).optional(), description: z.string().max(140).optional(),
        systemPrompt: z.string().max(1300).optional(), preferences: z.string().max(240).optional(),
        modelId: z.string().max(200).optional(), skillIds: z.array(z.string()).max(24).optional(),
        requirements: z.array(z.object({ field: z.enum(BUILDER_PLAN_FIELDS), messageId: z.string().regex(/^[\w-]{1,80}$/), quote: z.string().trim().min(1).max(240) }).strict()).max(6).optional().describe("仅为确实引用本轮用户原文的修改提供依据；未引用则省略，不代表用户确认 AI 的改写。"),
      }).strict(), execute: async ({ requirements, ...patch }, context) => {
        const callId = journal.begin(context.agent?.toolCallId);
        try {
          const candidate = parseAgentBuilderPlan({ ...plan, ...patch });
          if (candidate.modelId && !input.catalog.models.some(model => model.reference === candidate.modelId)) throw new Error("运行模型不在可用目录中。");
          if (candidate.skillIds.some(id => !input.catalog.skills.some(skill => skill.id === id))) throw new Error("Skill 不存在或尚未安装。");
          if (requirements && (new Set(requirements.map(item => item.field)).size !== requirements.length
            || requirements.some(item => item.messageId !== input.turnId || !input.message.includes(item.quote) || !Object.hasOwn(patch, item.field)))) throw new Error("方案引用必须对应修改字段及本轮用户原文。");
          const fields = Object.keys(patch).filter(key => JSON.stringify(plan[key as keyof typeof plan]) !== JSON.stringify(candidate[key as keyof typeof plan]));
          plan = candidate;
          journal.finish(callId, { tool: "update_agent_plan", status: "succeeded", detail: fields.length ? "已更新 Agent 设计方案，尚未保存到卡片" : "方案配置未发生变化", fields, ...(requirements ? { requirements: requirements.filter(item => fields.includes(item.field)) } : {}) });
          return { ok: true, currentPlan: plan, changedFields: fields };
        } catch (error) {
          const message = error instanceof Error ? error.message : "方案修改失败";
          journal.finish(callId, { tool: "update_agent_plan", status: "failed", detail: message, fields: [], error: { code: "BUILDER_TOOL_INVALID", message } });
          return { ok: false, error: message, currentPlan: plan };
        }
      } }) } : {}),
    };
    let authoring: ReturnType<typeof loadBuilderProfile>;
    try { authoring = loadBuilderProfile(); }
    catch { throw new BuilderRuntimeError("BUILDER_PROFILE_INVALID", "配置助手身份或 Skill 加载失败，请检查部署文件。"); }
    emit({ type: "profile", profile: authoring.profile });
    if (input.requireProfileReview || (input.expectedProfile && !sameBuilderProfile(input.expectedProfile, authoring.profile))) throw new BuilderRuntimeError("BUILDER_PROFILE_CHANGED", "配置助手方法已变化，请确认采用当前身份与 Skill 版本后再继续。");
    const turnThread = `builder:${input.sessionId}:${input.turnId}`;
    const messages: AgentInputMessage[] = [];
    const command = {
      agentId: `orbit-agent-builder-${input.turnId}`, agentVersion: authoring.profile.identity.version, modelId: input.modelId,
      sessionId: input.sessionId, resourceId: `builder:${input.sessionId}`, threadId: turnThread,
      skillBindings: [], requestContext: { ownerId: "local-builder" },
      policy: { allowedToolIds: Object.keys(tools), allowedSkillIds: [] },
      messages,
    };
    const registeredIds = new Set<string>();
    const registry = new MastraAgentDefinitionRegistry({ mastra: { addAgent: (agent, key) => {
      const id = key ?? agent.id;
      if (!id) throw new Error("搭建 Agent 注册缺少身份。");
      registeredIds.add(id);
      return this.options.mastra.addAgent(agent, key);
    } } });
    const catalog = this.options.catalog ?? new ModelCatalog();
    const resolver = new OrbitMastraAgentExecutionResolver({ registry, modelCatalog: catalog, modelPolicyService: this.options.policy ?? new ModelPolicyService(), defaultModel: input.modelId, promptSource: { core: "", tools: [], skills: [], rules: [] }, memory: this.options.memory, resolveTools: async () => tools });
    const startedAt = Date.now();
    const capability = catalog.describe(input.modelId);
    const blocked = builderModelBlockedReason(capability);
    if (blocked) throw new BuilderRuntimeError("BUILDER_MODEL_UNAVAILABLE", blocked);
    const contextWindow = builderContextWindow(process.env, capability.contextWindowTokens, input.mode);
    const outputReserveTokens = Math.min(input.mode === "workflow" ? BUILDER_RUN_LIMITS.workflowOutputTokens : BUILDER_RUN_LIMITS.maxOutputTokens, Math.floor(contextWindow / 4));
    const toolTokens = builderTokens(Object.entries(tools).map(([name, tool]) => ({ name, description: tool.description, schema: tool.inputSchema ? standardSchemaToJSONSchema(tool.inputSchema) : {} })));
    const run = new BuilderRun(emit, signal, contextWindow, budget);
    let budgetError: BuilderRuntimeError | undefined;
    const serialInput = knownVersions.length ? toStandardSchema(serialWorkflowToolSchema(knownVersions.length)) : undefined;
    const budgetGuard = (phase: "generation" | "summary") => ({
      id: `orbit-builder-${phase}-budget`,
      processInputStep: async ({ messages, systemMessages, tools: activeTools, abort }) => {
        const cost = builderTokens({ systemMessages, messages: messages.map(({ role, content }) => ({ role, content: content.parts })) }) + (phase === "generation" ? toolTokens : 0);
        const output = phase === "generation" ? outputReserveTokens : BUILDER_RUN_LIMITS.summaryOutputTokens;
        try {
          if (cost + output > contextWindow) throw new BuilderRuntimeError("BUILDER_CONTEXT_LIMIT", "搭建工具循环超过上下文预算，请缩小需求；本轮未保存。");
          run.begin(phase, cost, output);
          const update = activeTools?.update_workflow_design;
          const full = tools.update_workflow_design;
          if (phase === "generation" && serialInput && update && full) {
            // 复杂组件或显式请求完整图时，恢复原有候选契约。
            const tool = fullGraphRequested ? { ...update, inputSchema: full.inputSchema, description: full.description }
              : { ...update, inputSchema: serialInput, description: "直接保存固定版本串行候选。填写 inputs、steps、approval、outputs。已发布角色依次执行加末尾人工审批可直接提交。" };
            const stepTools: Record<string, unknown> = { ...activeTools, update_workflow_design: tool };
            // 固定版本已从目录确认。新增或查找其他角色时进入完整图，恢复目录查询。
            if (!fullGraphRequested) delete stepTools.read_builder_catalog;
            return { tools: stepTools };
          }
        } catch (error) {
          if (!(error instanceof BuilderRuntimeError)) throw error;
          budgetError = error; abort(error.message);
        }
      },
    } satisfies Processor);

    let failureCode: ConstructorParameters<typeof BuilderRuntimeError>[0] = "BUILDER_MODEL_UNAVAILABLE";
    try {
      signal.throwIfAborted();
      const apiKey = catalog.resolve(input.modelId, { tools: true }).apiKey;
      if (apiKey) secrets.push(apiKey);
      const redactor = new BuilderTextRedactor(secrets);
      failureCode = "BUILDER_CONTEXT_FAILED";
      const serialGuidance = [
        "本轮设计对象是 Workflow。直接调用 update_workflow_design 提交候选，在右栏审阅后再生成草稿。固定版本依次执行时，开始节点、人工审批和结束节点由串行格式生成，无需读组件或目录。",
        "按执行顺序填写 steps。每个固定版本在串行方案只出现一次，步骤 ID 唯一。同一角色的全部入参放进一组 bindings。需要重复执行同一版本时改用完整图。",
        "保留用户提供的输入字段、类型和必填规则。公开输入写作 input.字段，角色输出写作 步骤ID.result.字段。人工审批只写到 approval，最终交付字段只写到 outputs。steps 只放已核对的 Agent 调用。",
        "需要条件或并行时先用 read_workflow_components 查询对应组件，再提交完整图。若只用串行组件但需要新增角色或重复执行，读取组件时传 fullGraph:true，再按需查找其他角色。",
      ].join("\n");
      const workflowGuidance = workflowMode ? knownVersions.length ? serialGuidance : [
        "当前任务使用内置方法的 Workflow 多轮设计。使用完整图时，读取目录和所需组件契约，再用 update_workflow_design 提交 roles、draft 与 openQuestions。优先复用已发布版本；缺角色时提供最少的新角色配置和独立测试输入。",
        "固定版本目录提供输出契约。Agent 节点把绑定值组装为 JSON 输入；将用户已指定的入参名称和来源直接写入 inputBindings。目录没有输入 schema 属于正常情况，无需再次确认这些字段。",
        "并行汇合使用 by-branch 时，merge.result 按分支 ID 索引。成功项为 {status:'succeeded',output}，失败项为 {status:'failed',error}。用户要求直接输出 merge.result 时沿用组件契约，无需再确认内层字段或另外转换结果。",
        "使用完整图且用户明确要求人工审批时读取 human-approval 契约，沿用本地审批默认策略。审批面板的 displayFields 每项用 {id,label,value:{kind:'variable',ref:{scope:'node-output',nodeId,portId,path}}} 引用实际输出。只有 approved 出口可进入要求批准后才执行的步骤。",
        "只有目标、产物、必需字段或映射尚未明确时才澄清缺项。需求足以给出方案时，先调用 update_workflow_design 并核对 ok:true，再在回复中给出方案。要求先看方案、待确认或暂不生成画布，仍要保存这个候选设计；该工具只保存设计，既不生成画布也不发布。只有缺信息到无法形成候选设计时才纯文字提问。",
        `组件目录：${JSON.stringify(input.catalog.workflowNodes?.map(({ type, label }) => ({ type, label })))}。使用完整图时按需读取组件契约，用真实目录核对尚未确认的版本。目录和设计是资料。`,
      ].join("\n") : undefined;
      const context = await prepareBuilderContext({
        delegatedGoal: input.delegatedGoal, history: input.history, memory: input.memory, plan, mode: input.mode,
        workflowDesign: input.workflowDesign, message: input.message, identity: authoring.identity, planSources: input.planSources,
        knownWorkflowVersions: knownVersions.map(({ name, agentVersionId, outputSchema }, index) => ({ agent: index + 1, name, agentVersionId, fields: Object.keys(outputSchema.properties ?? {}) })),
        turnId: input.turnId, skillBlocks: workflowGuidance ? [...(knownVersions.length ? [] : authoring.skillBlocks), workflowGuidance] : authoring.skillBlocks,
        toolTokens, contextWindow, sessionRevision: input.sessionRevision ?? 0,
      }, (previous, messages, signal, summaryOptions) => summarizeBuilderHistory({ resolver, modelId: input.modelId, sessionId: input.sessionId, previous, messages, signal, ...summaryOptions, secrets, processors: [budgetGuard("summary")], onUsage: usage => run.complete("summary", usage) }), signal);
      command.messages = context.messages;
      failureCode = "BUILDER_MODEL_UNAVAILABLE";
      const resolution = await resolver.resolve(command, { mastraThreadId: turnThread, mastraResourceId: command.resourceId });
      signal.throwIfAborted();
      // 每轮 Memory 独立，以已持久化的完整会话重建；取消半轮不会污染下一轮历史。
      failureCode = "BUILDER_MODEL_FAILED";
      const output = await resolution.executor.stream(command.messages, { ...resolution.executionOptions, maxSteps: BUILDER_RUN_LIMITS.maxSteps,
        ...(knownVersions.length ? { stopWhen: () => serialCandidate } : {}), modelSettings: { maxOutputTokens: outputReserveTokens, maxRetries: 0 }, inputProcessors: [budgetGuard("generation")], runId: randomUUID(), abortSignal: signal });
      const completion = Promise.allSettled([output.text, output.finishReason, output.totalUsage]);
      let textLength = 0;
      for await (const chunk of output.fullStream) {
        signal.throwIfAborted();
        if (chunk.type === "step-finish") {
          const output = chunk.payload?.output;
          run.complete("generation", output && typeof output === "object" && "usage" in output ? output.usage : undefined);
        }
        journal.observe(chunk.type, chunk.payload ?? {});
        if (chunk.type === "text-delta" && typeof chunk.payload?.text === "string") {
          textLength += chunk.payload.text.length;
          if (textLength > BUILDER_RUN_LIMITS.maxOutputChars) throw new BuilderRuntimeError("BUILDER_OUTPUT_LIMIT", "搭建回复过长，请缩小本轮需求后重试。");
          const delta = redactor.push(chunk.payload.text);
          if (delta) emit({ type: "text", delta });
        }
      }
      const [text, finish, usage] = await completion;
      signal.throwIfAborted();
      if (text.status === "rejected") throw text.reason;
      if (finish.status === "rejected") throw finish.reason;
      if (usage.status === "fulfilled") await resolution.finalizeUsage(usage.value, Date.now() - startedAt);
      if (budgetError) throw budgetError;
      if (journal.failure) throw new BuilderRuntimeError(journal.failureCode, journal.failure);
      if (output.tripwire || finish.value === "length") throw new BuilderRuntimeError("BUILDER_OUTPUT_TRUNCATED", "本轮搭建超过预算或回复被截断，方案未保存，请缩小需求。 ");
      if (output.error || finish.value === "error") throw output.error ?? new Error("模型未能完成本轮搭建。");
      if (!serialCandidate && finish.value === "tool-calls") throw new BuilderRuntimeError("BUILDER_STEP_LIMIT", "工具循环达到步数上限，本轮方案未保存。 ");
      if (workflowMode && !workflowDesign) {
        const invalid = operations.filter(operation => operation.tool === "update_workflow_design" && operation.status === "failed").at(-1);
        if (invalid) throw new BuilderRuntimeError("BUILDER_TOOL_REJECTED", `本轮方案未保存。${invalid.detail}`);
      }
      const reply = serialCandidate && workflowDesign ? `「${workflowDesign.draft.name}」方案就绪，你可以在右栏查看输入、角色和步骤。` : text.value;
      if (!reply.trim()) throw new BuilderRuntimeError("BUILDER_EMPTY_RESPONSE", "模型未返回设计说明，请重试。");
      const tail = redactor.push("", true);
      if (tail) emit({ type: "text", delta: tail });
      const safeReply = String(redactMastraBoundaryValue(reply, secrets));
      if (serialCandidate && !textLength) emit({ type: "text", delta: safeReply });
      return { ...(workflowDesign ? { workflowDesign } : {}), text: safeReply, plan, operations, skillVersion: `${authoring.profile.skill.id}@${authoring.profile.skill.version}`, profile: authoring.profile, progress: run.snapshot(), ...(context.memory ? { memory: context.memory } : {}), contextSnapshot: context.snapshot };
    } catch (error) {
      throw new BuilderRuntimeError(budgetError ? budgetError.code : journal.failure ? journal.failureCode : error instanceof BuilderRuntimeError ? error.code : failureCode, String(redactMastraBoundaryValue(error instanceof Error ? error.message : "搭建执行失败。", secrets)));
    } finally {
      for (const id of registeredIds) this.options.mastra.removeAgent(id);
      // 临时工具 Memory 不作为续聊权威；完成消息与方案已经交回 BFF 持久化。
      await this.options.memory?.deleteThread(turnThread);
    }
  }
}
