import { WorkbenchOperations } from "./workbench-operations.service.js";
import { WorkbenchAttachments } from "./workbench-attachments.service.js";
import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import { readWorkbenchRuntimeEvents, WORKBENCH_RUN_LIMITS, parseWorkbenchMessage, type WorkbenchMessageInput, type WorkbenchRuntimeEvent } from "@orbit/runtime-contracts";
import { AgentProxyService } from "../runtime-connection/agent-proxy.service.js";
import { validateBuilderProgress } from "../agent-builder/builder-run-state.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import { WorkbenchGrants, type WorkbenchGrant } from "./workbench-grants.service.js";
import { WorkbenchToolRegistry } from "./workbench-tool-registry.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 主回合的异步执行生命周期；断开查询不会重发或取消，停止显式传播到 Runtime。 */
@Injectable()
export class WorkbenchExecution implements OnModuleDestroy {
  private readonly running = new Map<string, Promise<void>>();
  private closing = false;
  constructor(
    @Inject(WorkbenchStateService) private readonly state: WorkbenchStateService,
    @Inject(WorkbenchGrants) private readonly grants: WorkbenchGrants,
    @Inject(AgentProxyService) private readonly runtime: AgentProxyService,
    @Inject(WorkbenchAttachments) private readonly attachments: WorkbenchAttachments,
    @Inject(WorkbenchToolRegistry) private readonly tools: WorkbenchToolRegistry,
    @Inject(WorkbenchOperations) private readonly operations: WorkbenchOperations,
  ) {}
  start(id: string, input: WorkbenchMessageInput) {
    if (this.closing) throw new WorkbenchError("WORKBENCH_UNAVAILABLE", "主助手正在停止。", 503);
    // 重复请求即使本轮已结束也只返回记录，不能重新创建临时授权或启动模型。
    try { input = parseWorkbenchMessage(input); } catch { throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "主会话消息参数无效。"); }
    const session = this.state.get(id);
    let existing;
    try { existing = this.state.getTurn(id, input.turnId); }
    catch (error) { if (!(error instanceof WorkbenchError) || error.code !== "WORKBENCH_NOT_FOUND") throw error; }
    if (existing) return this.state.begin(id, input);
    if (input.spaceRun && !session.workspaceId) throw new WorkbenchError("WORKBENCH_SPACE_NOT_FOUND", "请先为当前会话选择工作区。", 404);
    const { token, grant } = this.grants.open(id, input?.turnId);
    try {
      const accepted = this.state.begin(id, input);
      if (accepted.replayed) { this.grants.close(token); return accepted; }
      const key = `${id}:${accepted.turn.id}`;
      // run 首次 await 前已安装授权及回合锁；异步失败转为可查询终态。
      const pending = this.run(id, accepted.turn.id, token, grant).finally(() => this.running.delete(key));
      this.running.set(key, pending); return accepted;
    } catch (error) { this.grants.close(token); throw error; }
  }
  cancel(id: string, turnId: string) {
    const stopped = this.state.cancel(id, turnId);
    this.grants.abort(id, turnId); return stopped;
  }
  async onModuleDestroy() {
    this.closing = true;
    for (const key of this.running.keys()) { const [id, turnId] = key.split(":"); this.cancel(id!, turnId!); }
    await Promise.allSettled(this.running.values());
  }
  private async run(id: string, turnId: string, token: string, grant: WorkbenchGrant) {
    const { controller } = grant;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, WORKBENCH_RUN_LIMITS.timeoutMs + 5000);
    try {
      const view = this.state.get(id), turn = view.turns.find(item => item.id === turnId)!;
      if (turn.saveWorkflowDraft) {
        const operation = await this.operations.saveSelectedWorkflowDraft(grant, turn.saveWorkflowDraft);
        controller.signal.throwIfAborted();
        if (operation.status !== "succeeded" || !operation.resources.some(resource => resource.type === "workflow")) {
          throw new WorkbenchError(operation.error?.code ?? "WORKBENCH_DRAFT_FAILED", operation.error?.message ?? "未能生成 Workflow 草稿。", 409);
        }
        this.state.complete(id, turnId, { reply: "已生成可编辑 Workflow 草稿，可以在右栏打开。" });
        return;
      }
      if (turn.replayWorkflowRun) {
        const operation = await this.operations.replaySelectedWorkflowRun(grant, turn.replayWorkflowRun);
        controller.signal.throwIfAborted();
        if (operation.status !== "succeeded" || !operation.resources.some(resource => resource.type === "run")) {
          throw new WorkbenchError(operation.error?.code ?? "WORKBENCH_TOOL_FAILED", operation.error?.message ?? "未能复跑 Workflow。", 409);
        }
        this.state.complete(id, turnId, { reply: "已按原输入发起新的运行。你可以打开「查看结果」跟踪进度。" });
        return;
      }
      if (turn.spaceRun) {
        const operation = await this.operations.runSelectedSpace(grant);
        controller.signal.throwIfAborted();
        if (operation.status !== "succeeded" || typeof operation.result?.reply !== "string") {
          throw new WorkbenchError("WORKBENCH_SPACE_RUN_FAILED", operation.error?.message ?? "工作区运行未完成。", 409);
        }
        this.state.complete(id, turnId, { reply: operation.result.reply });
        return;
      }
      const attachments = await this.attachments.list(id);
      const attachmentKinds = new Set(attachments.map(attachment => attachment.kind));
      const toolIds = this.tools.toolIds.filter(tool => {
        if (tool === "get_workflow_attachment" || tool === "import_workflow_attachment") return attachmentKinds.has("workflow");
        if (tool === "get_skill_attachment" || tool === "import_skill_attachment") return attachmentKinds.has("skill");
        return tool !== "run_space_csv";
      });
      const response = await this.runtime.workbenchTurnStream({ sessionId: id, turnId, modelId: view.modelId, grant: token, toolIds, message: turn.message, files: turn.files, recentFiles: view.turns.filter(item => item.id !== turnId).flatMap(item => item.files ?? []).slice(-12),
        ...this.state.context(id, turnId), attachments, tasks: view.tasks, resources: view.resources, operations: view.operations.slice(-50).map(({ id, tool, status, reservedId, resources, error }) => ({ id, tool, status, reservedId, resources, error })) }, controller.signal);
      if (!response.ok || !response.body) throw new WorkbenchError("WORKBENCH_UNAVAILABLE", "主助手运行服务未连接。", 502);
      let result: Extract<WorkbenchRuntimeEvent, { type: "result" }> | undefined;
      let progress;
      let partialReply = "", lastSaved = Date.now(), savedLength = 0;
      for await (const event of readWorkbenchRuntimeEvents(response.body, controller.signal)) {
        if (result) throw new WorkbenchError("WORKBENCH_RESULT_INVALID", "主助手在最终结果之后返回其他事件。", 502);
        if (event.type === "text") {
          partialReply += event.delta;
          if (partialReply.length > WORKBENCH_RUN_LIMITS.maxOutputChars) throw new WorkbenchError("WORKBENCH_RESULT_INVALID", "主助手增量回复超过预算。", 502);
          if (Date.now() - lastSaved > 250 || partialReply.length - savedLength >= 1000) { this.state.partialReply(id, turnId, partialReply); lastSaved = Date.now(); savedLength = partialReply.length; }
        }
        if (event.type === "error") throw new WorkbenchError(event.code, event.message, 502);
        if (event.type === "progress") { progress = validateBuilderProgress(event.progress, progress); this.state.progress(id, turnId, progress); this.grants.progress(token, progress); }
        if (event.type === "result") {
          const final = validateBuilderProgress(event.progress, progress);
          // 澄清可以不调用模型，仍须提交匹配的进度和完整的统计。
          if (!progress || JSON.stringify(final) !== JSON.stringify(progress) || final.generation.calls !== final.generation.completedCalls) throw new WorkbenchError("WORKBENCH_RESULT_INVALID", "主助手最终统计不完整。", 502);
          result = event;
        }
      }
      controller.signal.throwIfAborted();
      if (!result) throw new WorkbenchError("WORKBENCH_RESULT_INVALID", "主助手回复未完整返回。", 502);
      this.state.complete(id, turnId, { reply: result.text, context: result });
    } catch (error) {
      const current = this.state.get(id).turns.find(item => item.id === turnId);
      if (current?.status === "running") this.state.complete(id, turnId, { error: { code: timedOut ? "WORKBENCH_TIMEOUT" : error instanceof WorkbenchError ? error.code : "WORKBENCH_EXECUTION_FAILED", message: timedOut ? "本轮超时，已产生资源保留。" : error instanceof WorkbenchError ? error.message : "本轮执行未完成，请检查操作记录；已产生资源保留。" } });
    } finally { clearTimeout(timer); this.grants.close(token); }
  }
}
