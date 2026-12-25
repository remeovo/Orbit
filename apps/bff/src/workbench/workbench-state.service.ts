import type { WorkbenchSearchInput } from "@orbit/runtime-contracts";
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import {
  WORKBENCH_FILE_LIMITS, isWorkbenchContextError, parseWorkbenchCreate, parseWorkbenchMessage, parseWorkbenchPage, parseWorkbenchResource, workbenchId, parseWorkbenchLifecycle, parseWorkbenchWorkspace,
  type SpaceWorkflowRunReference, type WorkbenchRuntimeEvent, type WorkbenchSession, type WorkbenchSessionView, type WorkbenchTurn, type WorkbenchTask, type WorkbenchResource, type WorkbenchOperation,
} from "@orbit/runtime-contracts";
import { workbenchContextReply, workbenchHistory, validateWorkbenchContext } from "./workbench-context.js";
import { WorkbenchRepository } from "./workbench.repository.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 主会话与任务生命周期。只维护产品协调状态，不执行模型或实现 Agent 调度循环。 */
@Injectable()
export class WorkbenchStateService implements OnModuleInit {
  constructor(@Inject(WorkbenchRepository) private readonly repository: WorkbenchRepository) {}
  onModuleInit() { this.recoverInterrupted(); }
  /** 创建显式主会话和首个事件，不调用模型。 */
  create(value: unknown) {
    const input = this.parse(() => parseWorkbenchCreate(value));
    return this.repository.transaction(() => {
      this.repository.assertWorkspace(input.workspaceId);
      const now = Date.now();
      const session: WorkbenchSession = { id: randomUUID(), type: "workbench", ...input, revision: 0, lifecycle: "active", createdAt: now, updatedAt: now };
      this.repository.create(session);
      this.repository.append(session.id, { type: "session.updated", session });
      return this.get(session.id);
    });
  }
  /** 读取近期完整回合与任务、产物投影。 */
  get(id: string): WorkbenchSessionView {
    this.parse(() => workbenchId(id));
    const session = this.repository.session(id), history = this.history(id, { limit: 10 });
    return { ...session, turns: history.items, tasks: this.repository.tasks(id), operations: history.operations, resources: this.repository.resources(id),
      history: { totalTurns: history.totalTurns, ...(history.nextBefore === undefined ? {} : { nextBefore: history.nextBefore }) }, lastSequence: this.repository.lastSequence(id) };
  }
  /** 模型专用增量上下文；与界面近期历史分页分开，绝不静默丢弃未摘要原文。 */
  context(id: string, turnId: string) {
    const session = this.repository.session(id), turn = this.running(id, turnId);
    const history = workbenchHistory(session, this.repository.turns(id, 500, turn.ordinal), turn);
    return { sessionRevision: turn.baseRevision + 1, memory: session.memory, currentTaskId: session.currentTaskId, history };
  }
  /** 按稳定回合身份查询原记录，支持已不在近期窗口内的请求核对。 */
  getTurn(id: string, turnId: string) {
    this.parse(() => { workbenchId(id); workbenchId(turnId); });
    this.repository.session(id); return this.repository.turn(id, turnId);
  }
  /** 查找当前范围内可见的主会话标题。 */
  searchSessionTitles(input: WorkbenchSearchInput) {
    return this.repository.searchSessionTitles(input);
  }

  /** 按生命周期与不透明游标分页，不包含其他会话类型。 */
  list(value: unknown = {}) {
    const query = this.parse(() => parseWorkbenchPage(value));
    let anchor: { id: string; updatedAt: number } | undefined;
    if (query.cursor) anchor = this.parse(() => {
      let decoded;
      try { decoded = JSON.parse(Buffer.from(query.cursor!, "base64url").toString("utf8")); } catch { throw new Error("主会话游标无效。"); }
      if (!decoded || decoded.lifecycle !== query.lifecycle || typeof decoded.id !== "string" || !Number.isSafeInteger(decoded.updatedAt) || decoded.updatedAt < 0) throw new Error("主会话游标与筛选不符。");
      return { id: workbenchId(decoded.id), updatedAt: decoded.updatedAt as number };
    });
    const rows = this.repository.list(query.lifecycle, query.limit + 1, anchor), items = rows.slice(0, query.limit), last = items.at(-1);
    return { items, ...(rows.length > items.length && last ? { nextCursor: Buffer.from(JSON.stringify({ id: last.id, updatedAt: last.updatedAt, lifecycle: query.lifecycle })).toString("base64url") } : {}) };
  }
  /** 历史按完整回合分页，保留失败和中断记录。 */
  history(id: string, value: unknown = {}) {
    this.repository.session(id);
    const query = this.parse(() => parseWorkbenchPage(value));
    const totalTurns = this.repository.turnCount(id), before = query.before ?? totalTurns + 1;
    if (before > totalTurns + 1) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "历史游标超出当前会话。");
    const items = this.repository.turns(id, query.limit, before);
    return { items, totalTurns, operations: this.repository.operationsForTurns(id, items.map(turn => turn.id)), ...(items[0] && items[0].ordinal > 1 ? { nextBefore: items[0].ordinal } : {}) };
  }
  /** 从已提交序号回放事件，不执行原请求。 */
  events(id: string, value: unknown = {}) {
    this.repository.session(id);
    const query = this.parse(() => parseWorkbenchPage(value)), lastSequence = this.repository.lastSequence(id);
    if (query.after > lastSequence) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "事件游标超出当前会话。");
    const items = this.repository.events(id, query.after, query.limit);
    const last = items.at(-1)?.sequence ?? query.after;
    return { items, lastSequence, ...(last < lastSequence ? { nextAfter: last } : {}) };
  }
  /** 以稳定请求身份接收回合；重复内容只读取原结果。 */
  begin(id: string, value: unknown, workflowRun?: SpaceWorkflowRunReference) {
    const input = this.parse(() => parseWorkbenchMessage(value));
    return this.repository.transaction(() => {
      const session = this.repository.session(id);
      const fingerprint = createHash("sha256").update(JSON.stringify({ ...input, modelId: session.modelId })).digest("hex");
      const previous = this.repository.findTurn(id, input.turnId);
      // 幂等先于当前修订与运行锁检查；已完成请求重放也不能重启模型。
      if (previous) {
        if (previous.requestFingerprint !== fingerprint) throw new WorkbenchError("WORKBENCH_CONFLICT", "重复回合 ID 携带不同内容。", 409);
        return { turn: previous, replayed: true };
      }
      if (input.workflowRun?.versionId !== workflowRun?.versionId) {
        throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "此入口不支持从空间运行 Workflow。");
      }
      this.editable(session); this.revision(session, input.revision);
      if (this.repository.turns(id, 1)[0]?.status === "running") throw new WorkbenchError("WORKBENCH_BUSY", "主会话已有运行中的回合。", 409);
      const count = this.repository.turnCount(id);
      if (count >= 500) throw new WorkbenchError("WORKBENCH_LIMIT", "主会话已达到 500 个回合，请开始新会话。", 429);
      const files = input.fileIds?.map(fileId => {
        const staged = this.repository.messageFile(id, fileId);
        if (!staged || staged.turnId || staged.createdAt < Date.now() - WORKBENCH_FILE_LIMITS.stagedTtlMs) {
          throw new WorkbenchError("WORKBENCH_ATTACHMENT_NOT_FOUND", "消息附件已发送、已过期或不属于该会话，请重新添加。", 404);
        }
        return staged.file;
      });
      const turn: WorkbenchTurn = { ...(files?.length ? { files } : {}), id: input.turnId, sessionId: id, ordinal: count + 1, baseRevision: input.revision, requestFingerprint: fingerprint,
        message: input.message, ...(input.spaceRun && { spaceRun: input.spaceRun }), ...(workflowRun && { workflowRun }), ...(input.saveWorkflowDraft && { saveWorkflowDraft: input.saveWorkflowDraft }),
        ...(input.replayWorkflowRun && { replayWorkflowRun: input.replayWorkflowRun }), modelId: session.modelId, status: "running", startedAt: Date.now() };
      this.repository.saveTurn(turn);
      if (input.fileIds?.length) this.repository.bindMessageFiles(id, turn.id, input.fileIds);
      this.repository.append(id, { type: "turn.updated", turn }); this.touch(session);
      return { turn, replayed: false };
    });
  }
  /** 提交回合终态，保留待用户回答的任务及已产生资源。 */
  complete(id: string, turnId: string, result: { reply: string; context?: Extract<WorkbenchRuntimeEvent, { type: "result" }> } | { error: { code: string; message: string } }) {
    return this.repository.transaction(() => {
      const session = this.repository.session(id), turn = this.running(id, turnId);
      if ("reply" in result && (!result.reply.trim() || result.reply.length > 20000)) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "主助手回复为空或过长。");
      if ("error" in result && (!/^WORKBENCH_[A-Z_]+$/.test(result.error.code) || !result.error.message || result.error.message.length > 400)) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "主助手错误格式无效。");
      const context = "reply" in result && result.context ? validateWorkbenchContext(session, turn, this.context(id, turnId).history, result.context) : undefined;
      if (context) session.memory = context.memory;
      const finished: WorkbenchTurn = { ...turn, ...("reply" in result ? { reply: result.reply } : result), ...(context ? { contextSnapshot: context.snapshot } : {}), status: "reply" in result ? "succeeded" : "failed", finishedAt: Date.now() };
      if (isWorkbenchContextError(finished.error?.code) || finished.error?.code === "WORKBENCH_MODEL_FAILED") {
        const operations = this.repository.operations(id).filter(operation => operation.turnId === turnId);
        if (isWorkbenchContextError(finished.error?.code)) finished.reply = workbenchContextReply(operations);
        else if (operations.some(operation => operation.status === "succeeded" && operation.resources.some(resource => resource.type === "run"))) {
          finished.reply = "试跑或运行已启动。你可以打开「查看运行结果」查看最新状态。";
        }
      }
      this.repository.saveTurn(finished); this.repository.append(id, { type: "turn.updated", turn: finished });
      // 回复结束不代表子任务达成；仍活动的设计标记为暂停，保留继续所需上下文。
      this.stopTasks(id, turnId, "suspended"); this.touch(session);
      return finished;
    });
  }
  /** 幂等收敛活动回合状态；执行器的实际中止由运行层负责。 */
  cancel(id: string, turnId: string) {
    return this.repository.transaction(() => {
      const session = this.repository.session(id), turn = this.repository.turn(id, turnId);
      if (turn.status !== "running") return turn;
      const stopped: WorkbenchTurn = { ...turn, status: "cancelled", finishedAt: Date.now(), error: { code: "WORKBENCH_CANCELLED", message: "本轮已停止，已产生的资源保留。" } };
      this.repository.saveTurn(stopped); this.repository.append(id, { type: "turn.updated", turn: stopped });
      this.stopTasks(id, turnId, "cancelled"); this.touch(session); return stopped;
    });
  }
  /** 绑定预期修订归档、软删除或恢复；活动回合不能被隐藏。 */
  lifecycle(id: string, value: unknown) {
    const { revision, lifecycle } = this.parse(() => parseWorkbenchLifecycle(value));
    return this.repository.transaction(() => {
      const session = this.repository.session(id, true); this.revision(session, revision);
      if (this.repository.turns(id, 1)[0]?.status === "running") throw new WorkbenchError("WORKBENCH_BUSY", "运行中不能归档或删除主会话。", 409);
      if (session.lifecycle !== lifecycle) { session.lifecycle = lifecycle; this.touch(session); }
      // 删除返回回执；恢复后才能读取历史或事件。
      return { ...session, ...(lifecycle === "deleted" ? {} : this.get(id)) };
    });
  }
  /** 移动只更新主会话归属，历史和附件仍使用原会话 ID。 */
  move(id: string, value: unknown) {
    const { revision, workspaceId } = this.parse(() => { workbenchId(id); return parseWorkbenchWorkspace(value); });
    return this.repository.transaction(() => {
      const session = this.repository.session(id);
      this.editable(session);
      this.revision(session, revision);
      if (this.repository.turns(id, 1)[0]?.status === "running") throw new WorkbenchError("WORKBENCH_BUSY", "运行中不能移动主会话。", 409);
      this.repository.assertWorkspace(workspaceId);
      if ((session.workspaceId ?? null) !== workspaceId) {
        session.workspaceId = workspaceId;
        this.touch(session);
      }
      return this.get(id);
    });
  }
  /** 记录受主回合约束的设计任务，本地首版仅允许一个活动设计。 */
  createTask(id: string, turnId: string, input: Pick<WorkbenchTask, "id" | "kind" | "goal"> & Partial<Pick<WorkbenchTask, "source" | "parentTaskId" | "roleId" | "roleDesignHash">>) {
    this.parse(() => { workbenchId(input.id); if (Object.keys(input).some(key => !["id", "kind", "goal", "source", "parentTaskId", "roleId", "roleDesignHash"].includes(key)) || !["agent-design", "workflow-design"].includes(input.kind) || !input.goal.trim() || input.goal.length > 2000) throw new Error("子任务目标无效。"); });
    return this.repository.transaction(() => {
      const session = this.repository.session(id); this.running(id, turnId);
      if (input.roleDesignHash !== undefined && !/^[a-f0-9]{64}$/.test(input.roleDesignHash)) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "角色需求哈希无效。");
      if (input.source) this.parse(() => parseWorkbenchResource(input.source));
      if (input.parentTaskId && !this.repository.tasks(id).some(item => item.id === input.parentTaskId && item.kind === "workflow-design" && !item.abandoned)) throw new WorkbenchError("WORKBENCH_CONFLICT", "父流程任务不存在或已放弃。", 409);
      const tasks = this.repository.tasks(id), previous = tasks.find(task => task.id === input.id);
      if (previous) {
        if (previous.turnId !== turnId || previous.goal !== input.goal || previous.kind !== input.kind) throw new WorkbenchError("WORKBENCH_CONFLICT", "重复任务 ID 与原任务不一致。", 409);
        return previous;
      }
      if (tasks.length >= 24 || tasks.some(task => task.status === "running")) throw new WorkbenchError("WORKBENCH_BUSY", "已有活动子任务或达到 24 项任务上限。", 409);
      const now = Date.now(), task: WorkbenchTask = { ...input, sessionId: id, turnId, status: "running", resources: [], createdAt: now, updatedAt: now };
      session.currentTaskId = task.id;
      this.repository.saveTask(task); this.repository.append(id, { type: "task.updated", task }); this.touch(session); return task;
    });
  }
  /** 原子提交任务状态和产物引用，不代表相关产品操作已执行。 */
  updateTask(id: string, turnId: string, taskId: string, patch: Pick<WorkbenchTask, "status"> & Partial<Pick<WorkbenchTask, "question" | "resources" | "designSessionId" | "progress" | "abandoned">>) {
    return this.repository.transaction(() => {
      const session = this.repository.session(id); this.running(id, turnId);
      const task = this.repository.tasks(id).find(item => item.id === taskId && item.turnId === turnId);
      if (!task || task.status !== "running") throw new WorkbenchError("WORKBENCH_CONFLICT", "子任务不属于当前活动回合或已结束。", 409);
      if (Object.keys(patch).some(key => !["status", "question", "resources", "designSessionId", "progress", "abandoned"].includes(key)) || !["awaiting_user", "suspended", "succeeded", "failed", "cancelled"].includes(patch.status)
        || (patch.status === "awaiting_user" && !patch.question?.trim()) || (patch.question !== undefined && patch.question.length > 2000)
        || (patch.designSessionId !== undefined && !/^[\w-]{1,200}$/.test(patch.designSessionId))) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "子任务状态或问题无效。");
      const resources = this.parse(() => (patch.resources ?? task.resources).map(parseWorkbenchResource));
      if (resources.length > 24) throw new WorkbenchError("WORKBENCH_LIMIT", "子任务结果引用过多。", 429);
      const next = { ...task, ...patch, resources, updatedAt: Date.now() };
      if (next.abandoned && session.currentTaskId === taskId) delete session.currentTaskId;
      this.repository.saveTask(next); this.repository.append(id, { type: "task.updated", task: next });
      for (const resource of resources) this.resource(id, turnId, resource);
      this.touch(session); return next;
    });
  }
  /** 已创建的专业设计身份先落盘，回合中断后仍可找回原方案，不再次创建。 */
  attachDesign(id: string, turnId: string, taskId: string, designSessionId: string) {
    return this.repository.transaction(() => {
      const session = this.repository.session(id); this.running(id, turnId); this.parse(() => workbenchId(designSessionId));
      const task = this.repository.tasks(id).find(item => item.id === taskId && item.turnId === turnId && item.status === "running");
      if (!task) throw new WorkbenchError("WORKBENCH_CONFLICT", "子任务不属于当前活动回合。", 409);
      const next = { ...task, designSessionId, updatedAt: Date.now() };
      this.repository.saveTask(next); this.repository.append(id, { type: "task.updated", task: next }); this.touch(session); return next;
    });
  }
  /** 在新回合继续原设计，保留设计会话与已产生资源。 */
  resumeTask(id: string, turnId: string, taskId: string) {
    return this.repository.transaction(() => {
      const session = this.repository.session(id); this.running(id, turnId);
      const tasks = this.repository.tasks(id), task = tasks.find(item => item.id === taskId);
      if (!task || task.abandoned || task.status === "running" || tasks.some(item => item.status === "running")) throw new WorkbenchError("WORKBENCH_CONFLICT", "子任务不能在当前状态继续。", 409);
      const resumed: WorkbenchTask = { ...task, turnId, status: "running", question: undefined, updatedAt: Date.now() };
      session.currentTaskId = task.id;
      this.repository.saveTask(resumed); this.repository.append(id, { type: "task.updated", task: resumed }); this.touch(session); return resumed;
    });
  }
  /** 显式切换只改变焦点，保留原设计和待确认问题；不能指向其他主会话或已放弃任务。 */
  selectTask(id: string, turnId: string, taskId: string) {
    return this.repository.transaction(() => {
      const session = this.repository.session(id); this.running(id, turnId);
      const tasks = this.repository.tasks(id), task = tasks.find(item => item.id === taskId);
      if (!task || task.abandoned || tasks.some(item => item.status === "running")) throw new WorkbenchError("WORKBENCH_CONFLICT", "任务不存在、已放弃或仍有活动设计。", 409);
      session.currentTaskId = task.id; this.touch(session); return task;
    });
  }
  /** 关联产品实际返回的资源身份，去重且不存配置正文。 */
  linkResource(id: string, turnId: string, value: WorkbenchResource) {
    const resource = this.parse(() => parseWorkbenchResource(value));
    return this.repository.transaction(() => {
      const session = this.repository.session(id); this.running(id, turnId); this.resource(id, turnId, resource); this.touch(session);
    });
  }
  /** 真实产品操作单独落盘；已开始的副作用即使在停止后返回，也必须保留结果。 */
  recordOperation(operation: WorkbenchOperation) {
    return this.repository.transaction(() => {
      const session = this.repository.session(operation.sessionId, true);
      const previous = this.repository.operations(session.id).find(item => item.id === operation.id);
      if (!previous) this.running(session.id, operation.turnId);
      else if (!["pending", "running"].includes(previous.status)) throw new WorkbenchError("WORKBENCH_CONFLICT", "产品操作已结束，不能覆盖结果。", 409);
      this.repository.saveOperation(operation);
      this.repository.append(session.id, { type: "operation.updated", operation });
      for (const resource of operation.resources) this.resource(session.id, operation.turnId, resource);
      this.touch(session); return operation;
    });
  }
  /** 增量回复只供显示，失败/停止后不能被当作已完成消息。 */
  partialReply(id: string, turnId: string, text: string) {
    if (text.length > 20000) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "主助手增量回复过长。");
    return this.repository.transaction(() => {
      const session = this.repository.session(id), turn = this.running(id, turnId);
      const next = { ...turn, partialReply: text }; this.repository.saveTurn(next);
      this.repository.append(id, { type: "turn.updated", turn: next }); this.touch(session);
    });
  }
  /** 子任务执行统计留在对应任务，刷新可见且不改变设计方案。 */
  designProgress(id: string, turnId: string, taskId: string, progress: NonNullable<WorkbenchTask["progress"]>) {
    return this.repository.transaction(() => {
      const session = this.repository.session(id); this.running(id, turnId);
      const task = this.repository.tasks(id).find(item => item.id === taskId && item.turnId === turnId && item.status === "running");
      if (!task) throw new WorkbenchError("WORKBENCH_CONFLICT", "子任务已结束。", 409);
      const next = { ...task, progress }; this.repository.saveTask(next);
      this.repository.append(id, { type: "task.updated", task: next }); this.touch(session);
    });
  }
  /** 运行用量从受信执行事件记录，不从回复文字推断。 */
  progress(id: string, turnId: string, progress: NonNullable<WorkbenchTurn["progress"]>) {
    return this.repository.transaction(() => {
      const session = this.repository.session(id), turn = this.running(id, turnId);
      const next = { ...turn, progress }; this.repository.saveTurn(next);
      this.repository.append(id, { type: "turn.updated", turn: next }); this.touch(session);
    });
  }
  /** 仅 BFF 启动时执行；活动模型请求无法自动续跑，重放事件不重新调度。 */
  recoverInterrupted() {
    return this.repository.transaction(() => this.repository.recoverInterrupted(turn => {
      const session = this.repository.session(turn.sessionId, true);
      const next: WorkbenchTurn = { ...turn, status: "interrupted", finishedAt: Date.now(), error: { code: "WORKBENCH_INTERRUPTED", message: "服务重启，本轮中断；已产生资源保留，继续前请核对。" } };
      this.repository.saveTurn(next); this.repository.append(session.id, { type: "turn.updated", turn: next });
      this.stopTasks(session.id, turn.id, "interrupted"); this.touch(session);
    }));
  }
  private resource(id: string, turnId: string, resource: WorkbenchResource) {
    const existing = this.repository.resources(id), previous = existing.find(item => item.id === resource.id && item.type === resource.type);
    if (JSON.stringify(previous) === JSON.stringify(resource)) return;
    if (!previous && existing.length >= 100) throw new WorkbenchError("WORKBENCH_LIMIT", "主会话已关联 100 项资源。", 429);
    this.repository.append(id, { type: "resource.linked", turnId, resource });
  }
  private stopTasks(id: string, turnId: string, status: WorkbenchTask["status"]) {
    for (const task of this.repository.tasks(id)) if (task.turnId === turnId && (status === "cancelled" ? ["running", "queued", "awaiting_user"] : ["running", "queued"]).includes(task.status)) {
      const next = { ...task, status, updatedAt: Date.now() };
      this.repository.saveTask(next); this.repository.append(id, { type: "task.updated", task: next });
    }
  }
  private running(id: string, turnId: string) {
    const turn = this.repository.turn(id, turnId);
    if (turn.status !== "running") throw new WorkbenchError("WORKBENCH_CONFLICT", "回合已结束，不能继续写入。", 409);
    return turn;
  }
  private touch(session: WorkbenchSession) {
    session.revision++; session.updatedAt = Math.max(Date.now(), session.updatedAt);
    this.repository.saveSession(session); this.repository.append(session.id, { type: "session.updated", session });
  }
  private revision(session: WorkbenchSession, revision: number) {
    if (session.revision !== revision) throw new WorkbenchError("WORKBENCH_CONFLICT", "主会话修订已变化，请刷新。", 409);
  }
  private editable(session: WorkbenchSession) {
    if (session.lifecycle !== "active") throw new WorkbenchError("WORKBENCH_READ_ONLY", "该主会话只读，请先恢复。", 409);
  }
  private parse<T>(work: () => T): T {
    try { return work(); } catch (error) { throw new WorkbenchError("WORKBENCH_INPUT_INVALID", error instanceof Error ? error.message : "主会话输入无效。"); }
  }
}
