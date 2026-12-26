import { createContentHash, stableSerialize, WORKFLOW_TOOL_RECONCILIATION_REQUIRED, workflowRunReplayBlock } from "@orbit/workflow-core";
import { Inject, Injectable } from "@nestjs/common";
import { parseBuilderWorkflowDesign, previewBuilderWorkflowDesign, type AgentBuilderSession, type WorkbenchResource, type WorkbenchTask, type WorkbenchToolCall } from "@orbit/runtime-contracts";
import { AgentBuilderService, AgentBuilderError } from "../agent-builder/agent-builder.service.js";
import { BuilderWorkflowService } from "../agent-builder/builder-workflow.service.js";
import { AgentVersionNotFoundError, AgentVersionService } from "../agents/agent-version.service.js";
import { AgentWorkbenchService } from "../agents/agent-workbench.service.js";
import { WorkflowNotFoundError } from "../workflows/workflows.errors.js";
import { WorkflowsService } from "../workflows/workflows.service.js";
import { WorkflowRunControlError } from "../workflow-runs/workflow-runs.errors.js";
import { WorkflowRunsService } from "../workflow-runs/workflow-runs.service.js";
import { WorkbenchAttachments } from "./workbench-attachments.service.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import { WorkbenchDesignRunner } from "./workbench-design-runner.service.js";
import type { WorkbenchGrant } from "./workbench-grants.service.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 流程任务协调只适配现有设计、Workflow 和运行服务，不生成或执行另一套图。 */
@Injectable()
export class WorkbenchWorkflowTools {
  constructor(@Inject(AgentBuilderService) private readonly builder: AgentBuilderService,
    @Inject(BuilderWorkflowService) private readonly designs: BuilderWorkflowService,
    @Inject(WorkbenchStateService) private readonly state: WorkbenchStateService,
    @Inject(WorkbenchDesignRunner) private readonly runner: WorkbenchDesignRunner,
    @Inject(WorkflowsService) private readonly workflows: WorkflowsService,
    @Inject(WorkflowRunsService) private readonly runs: WorkflowRunsService,
    @Inject(AgentVersionService) private readonly versions: AgentVersionService,
    @Inject(WorkbenchAttachments) private readonly attachments: WorkbenchAttachments,
    @Inject(AgentWorkbenchService) private readonly agentTests: AgentWorkbenchService) {}
  async execute(call: WorkbenchToolCall, reservedId: string, scope: WorkbenchGrant) {
    const args = call.arguments, sessionId = scope.sessionId, turnId = scope.turnId;
    const empty: WorkbenchResource[] = [];
    const linked = this.state.get(sessionId).resources;
    if (call.tool === "get_workflow_attachment" || call.tool === "import_workflow_attachment") {
      const id = String(args.attachmentId);
      const preview = await this.attachments.previewWorkflow(sessionId, id);
      const { attachment, nodes, edges, diagnostics, publishable, workflowId } = preview;
      // 模型只需要可行动的摘要，完整诊断由右侧预览读取。
      const validation = { publishable, diagnosticCount: diagnostics.length, diagnostics: diagnostics.slice(0, 8).map(({ code, severity, message, location }) => ({ code, severity, message: message.slice(0, 240), location })) };
      if (call.tool === "get_workflow_attachment") {
        return { data: { attachmentId: id, name: attachment.workflowName, nodeCount: nodes.length, edgeCount: edges.length, workflowId, ...validation }, resources: empty };
      }
      if (linked.length >= 100 && !linked.some(resource => resource.type === "workflow" && resource.id === workflowId)) {
        throw new WorkbenchError("WORKBENCH_LIMIT", "主会话产物引用已满，请开始新会话。", 429);
      }
      const draft = await this.attachments.importWorkflow(sessionId, id, scope.controller.signal);
      return { data: { attachmentId: id, workflowId: draft.id, name: draft.name.slice(0, 120), revision: draft.revision, ...validation },
        resources: [{ type: "workflow", id: draft.id, revision: draft.revision }] as WorkbenchResource[] };
    }
    if (call.tool === "save_workflow_design" && linked.length >= 100) throw new WorkbenchError("WORKBENCH_LIMIT", "主会话产物引用已满，请开始新会话。", 429);
    if (call.tool === "list_workflows") {
      const query = String(args.search ?? "").toLowerCase(), rows = this.workflows.listDrafts().filter(draft => `${draft.name} ${draft.summary}`.toLowerCase().includes(query));
      return { data: { workflows: rows.slice(0, 20).map(({ id, revision, name, summary }) => ({ id, revision, name, summary })), total: rows.length }, resources: empty };
    }
    if (call.tool === "bind_workflow_draft_agent") return this.bindDraftAgent(call.arguments, linked, scope.controller.signal);
    if (call.tool === "update_workflow_draft") {
      const id = String(args.workflowId);
      if (!linked.some(resource => resource.type === "workflow" && resource.id === id)) throw new WorkbenchError("WORKBENCH_FORBIDDEN", "工作流草稿不属于当前会话。", 403);
      const draft = this.workflows.getDraft(id);
      if (draft.revision !== args.revision) throw new WorkbenchError("WORKBENCH_CONFLICT", "草稿有更新，请读取最新修订后再调整。", 409);
      const patch = args.patch as { name?: string; summary?: string; node?: { id: string; label: string } };
      const name = patch.name?.trim(), node = patch.node;
      if (node && !draft.nodes.some(item => item.id === node.id)) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "草稿中找不到指定节点。", 404);
      const summary = patch.summary ?? draft.summary;
      const nodes = node ? draft.nodes.map(item => item.id === node.id ? { ...item, label: node.label.trim() } : item) : draft.nodes;
      scope.controller.signal.throwIfAborted();
      const saved = this.workflows.saveDraft(id, { expectedRevision: draft.revision, draft: { ...draft, name: name ?? draft.name, summary, nodes } });
      return { data: { workflow: { id, name: saved.name, summary: saved.summary, revision: saved.revision }, ...(node ? { node: { id: node.id, label: node.label.trim() } } : {}) }, resources: [{ type: "workflow", id, revision: saved.revision }] as WorkbenchResource[] };
    }
    if (call.tool === "get_workflow") {
      const draft = this.workflows.getDraft(String(args.workflowId));
      return { data: { workflow: { id: draft.id, revision: draft.revision, name: draft.name, summary: draft.summary, nodes: draft.nodes.map(({ id, label, type }) => ({ id, label, type })), inputs: draft.nodes.flatMap(node => node.kind === "builtin" && node.type === "start" ? node.config.inputs : []), diagnostics: this.workflows.previewImport(draft).diagnostics } }, resources: empty };
    }
    if (call.tool === "run_workflow") {
      let draft = typeof args.workflowId === "string" ? this.workflows.getDraft(args.workflowId) : undefined;
      if (draft && draft.revision !== args.revision) throw new WorkbenchError("WORKBENCH_CONFLICT", "画布已修改，请重新读取最新修订后运行。", 409);
      const signal = scope.controller.signal;
      const sourceRunId = typeof args.sourceRunId === "string" ? args.sourceRunId : undefined;
      let inputs = args.inputs as Record<string, unknown>;
      if (sourceRunId) {
        if (!linked.some(resource => resource.type === "run" && resource.id === sourceRunId)) {
          throw new WorkbenchError("WORKBENCH_FORBIDDEN", "原运行不属于当前主会话。", 403);
        }
        const source = await this.runs.get(sourceRunId, signal);
        const blocked = workflowRunReplayBlock(source);
        if (blocked) throw new WorkbenchError(source.error?.code === WORKFLOW_TOOL_RECONCILIATION_REQUIRED
          ? "WORKBENCH_RECONCILIATION_REQUIRED" : "WORKBENCH_CONFLICT", blocked, 409);
        if (source.mode !== "draft" || draft && source.workflowId !== draft.id) {
          throw new WorkbenchError("WORKBENCH_WORKFLOW_INPUT_INVALID", "原运行须为同一 Workflow 的完整草稿试跑。");
        }
        // 由原运行锁定 Workflow，启动仍校验本次读取的草稿修订。
        draft ??= this.workflows.getDraft(source.workflowId);
        inputs = source.inputs;
      }
      if (!draft) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "缺少试跑的 Workflow 草稿。");
      const workflowId = draft.id;
      const workflowLinked = linked.some(resource => resource.type === "workflow" && resource.id === workflowId);
      if (linked.length + (workflowLinked ? 1 : 2) > 100) throw new WorkbenchError("WORKBENCH_LIMIT", "主会话产物引用已满，请开始新会话。", 429);
      signal.throwIfAborted();
      let run;
      try { run = await this.runs.start({ workflowId: draft.id, mode: "draft", expectedRevision: draft.revision, inputs }); }
      catch (error) {
        if (error instanceof WorkflowRunControlError && error.code === "WORKFLOW_REVISION_CONFLICT") {
          throw new WorkbenchError("WORKBENCH_CONFLICT", "画布已修改，请重新读取最新修订后运行。", 409);
        }
        if (error instanceof WorkflowRunControlError && error.statusCode === 400 && error.code === "WORKFLOW_RUN_INPUT_INVALID") {
          throw new WorkbenchError("WORKBENCH_WORKFLOW_INPUT_INVALID", error.message.slice(0, 380));
        }
        throw error;
      }
      return { data: { runId: run.id, status: run.status, workflowId: draft.id, revision: draft.revision, ...(sourceRunId ? { sourceRunId } : {}) }, resources: [{ type: "workflow", id: draft.id, revision: draft.revision }, { type: "run", id: run.id }] as WorkbenchResource[] };
    }
    if (call.tool === "cancel_run") {
      if (!this.state.get(sessionId).resources.some(resource => resource.type === "run" && resource.id === args.runId)) throw new WorkbenchError("WORKBENCH_FORBIDDEN", "运行不属于当前主会话。", 403);
      const run = await this.runs.cancel(String(args.runId));
      return { data: { runId: run.id, status: run.status }, resources: empty };
    }
    let task = this.state.get(sessionId).tasks.find(task => task.id === args.taskId && task.kind === "workflow-design");
    if (!task && (args.taskId !== undefined || call.tool !== "design_workflow")) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "流程任务不属于当前主会话。", 404);
    if (call.tool === "get_workflow_design") {
      if (!task?.designSessionId) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "流程设计尚未创建。", 404);
      return { data: this.result(task, await this.builder.get(task.designSessionId), args.roleId), resources: empty };
    }
    if (task?.abandoned && call.tool !== "abandon_workflow_design") throw new WorkbenchError("WORKBENCH_CONFLICT", "已放弃的流程任务不能自动恢复。", 409);
    if (scope.activeDesign) throw new WorkbenchError("WORKBENCH_BUSY", "本轮已有活动专业任务。", 409);
    scope.activeDesign = true;
    try {
      if (call.tool === "abandon_workflow_design") {
        if (!task!.abandoned) { this.state.resumeTask(sessionId, turnId, task!.id); this.state.updateTask(sessionId, turnId, task!.id, { status: "cancelled", abandoned: true }); }
        return { data: { taskId: task!.id, abandoned: true }, resources: empty };
      }
      if (!task) {
        const source = args.workflowId ? this.workflows.getDraft(String(args.workflowId)) : undefined;
        task = this.state.createTask(sessionId, turnId, { id: reservedId, kind: "workflow-design", goal: String(args.message).slice(0, 2000), ...(source ? { source: { type: "workflow", id: source.id, revision: source.revision } } : {}) });
      } else this.state.resumeTask(sessionId, turnId, task.id);
      this.checkCanvas(task);
      const designId = task.designSessionId ?? `design-${task.id}`;
      if (!task.designSessionId) this.state.attachDesign(sessionId, turnId, task.id, designId);
      let design: AgentBuilderSession;
      try { design = await this.builder.get(designId); }
      catch (error) {
        if (!(error instanceof AgentBuilderError) || error.code !== "BUILDER_NOT_FOUND" || call.tool !== "design_workflow") throw error;
        design = await this.builder.create({ mode: "workflow", modelId: this.state.get(sessionId).modelId }, designId);
        if (task.source) design = await this.seed(design, task.source.id);
      }
      if (call.tool === "design_workflow") {
        const result = await this.runner.run(scope, task, design, String(args.message), call.operationId);
        return { data: { ...this.result(task, result.saved), reply: result.reply, executionUsage: result.executionUsage }, resources: empty };
      }
      if (design.revision !== args.revision) throw new WorkbenchError("WORKBENCH_CONFLICT", "流程设计已更新，请读取最新方案。", 409);
      if (call.tool === "bind_workflow_role") {
        const source = this.state.get(sessionId).tasks.find(item => item.id === args.agentTaskId && item.kind === "agent-design" && !item.abandoned);
        const agent = source?.resources.find(resource => resource.type === "agent");
        if (!source?.designSessionId || source.parentTaskId !== task.id || source.roleId !== args.roleId || !agent || agent.revision === undefined || !this.state.get(sessionId).resources.some(resource => resource.type === "run" && resource.id === args.runId)) throw new WorkbenchError("WORKBENCH_FORBIDDEN", "需要本会话已保存的配置任务和已关联试跑。", 403);
        const role = design.workflowDesign?.roles.find(item => item.id === args.roleId);
        if (!role?.plan || source.roleDesignHash !== await createContentHash({ plan: role.plan, testInputs: role.testInputs })) throw new WorkbenchError("WORKBENCH_CONFLICT", "流程角色需求已变化，旧配置任务与试跑不能绑定到新需求。", 409);
        const saved = await this.designs.bindTestedRole(design.id, design.revision, String(args.roleId), agent.id, agent.revision, String(args.runId));
        if (this.runner.active(scope)) this.state.updateTask(sessionId, turnId, task.id, { status: "awaiting_user", question: "角色已固定并绑定，请继续确认流程。" });
        return { data: this.result(task, saved), resources: [agent] };
      }
      if (call.tool !== "save_workflow_design") throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "未知流程操作。");
      if (design.workflowDesign?.roles.some(role => !role.agentVersionId)) throw new WorkbenchError("WORKBENCH_DESIGN_PENDING", "请先通过配置子任务补齐角色、独立试跑并绑定固定版本。");
      if (design.workflowDraftId && !task.resources.length && this.workflows.getDraft(design.workflowDraftId).revision !== 0) throw new WorkbenchError("WORKBENCH_CONFLICT", "上次生成的画布已被人工修改，原设计保留。", 409);
      const saved = await this.designs.materialize(design.id, design.revision), draft = this.workflows.getDraft(saved.workflowDraftId!);
      const resource: WorkbenchResource = { type: "workflow", id: draft.id, revision: draft.revision };
      if (this.runner.active(scope)) this.state.updateTask(sessionId, turnId, task.id, { status: "succeeded", resources: [resource] });
      return { data: this.result(task, saved), resources: [resource] };
    } catch (error) {
      const pending = error instanceof AgentBuilderError && error.code === "BUILDER_WORKFLOW_PENDING"
        || error instanceof WorkbenchError && error.code === "WORKBENCH_DESIGN_PENDING";
      if (pending && error instanceof Error) {
        if (this.runner.active(scope)) this.state.updateTask(sessionId, turnId, task!.id, { status: "awaiting_user", question: error.message });
        throw new WorkbenchError("WORKBENCH_DESIGN_PENDING", error.message);
      }
      if (task && this.runner.active(scope) && this.state.get(sessionId).tasks.some(item => item.id === task!.id && item.status === "running")) this.state.updateTask(sessionId, turnId, task.id, { status: "failed" });
      if (error instanceof WorkflowNotFoundError && call.tool === "design_workflow") throw new WorkbenchError("WORKBENCH_NOT_FOUND", "找不到指定的 Workflow 草稿。请核对草稿 ID，或明确从空白创建新方案。", 404);
      if (error instanceof AgentBuilderError) throw new WorkbenchError(error.code === "BUILDER_CONFLICT" ? "WORKBENCH_CONFLICT" : "WORKBENCH_DESIGN_FAILED", error.message, error.status);
      throw error;
    } finally { scope.activeDesign = false; }
  }
  private async bindDraftAgent(args: WorkbenchToolCall["arguments"], linked: WorkbenchResource[], signal: AbortSignal) {
    const workflowId = String(args.workflowId), runId = String(args.runId), versionId = String(args.versionId);
    if (!linked.some(resource => resource.type === "workflow" && resource.id === workflowId)
      || !linked.some(resource => resource.type === "run" && resource.id === runId)) {
      throw new WorkbenchError("WORKBENCH_FORBIDDEN", "需要当前会话关联的草稿与独立试跑。", 403);
    }
    const draft = this.workflows.getDraft(workflowId);
    if (draft.revision !== args.revision) throw new WorkbenchError("WORKBENCH_CONFLICT", "草稿已有更新，请读取最新修订。", 409);
    const node = draft.nodes.find(item => item.id === args.nodeId);
    if (node?.kind !== "builtin" || node.type !== "agent") throw new WorkbenchError("WORKBENCH_NOT_FOUND", "主流程中找不到指定的 Agent 节点。", 404);
    let version;
    try { version = this.versions.get(versionId); }
    catch (error) {
      if (error instanceof AgentVersionNotFoundError) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "指定的 Agent 发布版本不存在。", 404);
      throw error;
    }
    const run = await this.runs.get(runId);
    const test = this.agentTests.history(version.agentProfileId).find(item => item.run.id === runId);
    if (run.status !== "succeeded" || test?.configuration.contentHash !== version.contentHash) {
      throw new WorkbenchError("WORKBENCH_DESIGN_PENDING", "独立试跑须成功，且试跑配置必须与指定发布版本一致。");
    }
    // 保留已导入图的下游映射，输出契约变化须在画布核对。
    if (stableSerialize(node.config.outputSchema) !== stableSerialize(version.outputSchema)) {
      throw new WorkbenchError("WORKBENCH_WORKFLOW_INPUT_INVALID", "发布版本的输出契约与原节点不同，请在画布核对输出和下游映射。");
    }
    signal.throwIfAborted();
    if (this.workflows.getDraft(workflowId).revision !== draft.revision) throw new WorkbenchError("WORKBENCH_CONFLICT", "核对试跑期间草稿已有更新，请读取最新修订。", 409);
    const saved = node.config.agentVersionId === version.id && node.config.agentProfileId === version.agentProfileId ? draft
      : this.workflows.saveDraft(workflowId, { expectedRevision: draft.revision, draft: { ...draft, nodes: draft.nodes.map(item => item === node
        ? { ...node, config: { ...node.config, agentVersionId: version.id, agentProfileId: version.agentProfileId } } : item) } });
    return { data: { workflowId, revision: saved.revision, nodeId: node.id, versionId, runId },
      resources: [{ type: "workflow", id: workflowId, revision: saved.revision }] as WorkbenchResource[] };
  }
  private checkCanvas(task: WorkbenchTask) {
    const resource = task.resources.find(resource => resource.type === "workflow") ?? task.source;
    if (resource && this.workflows.getDraft(resource.id).revision !== resource.revision) throw new WorkbenchError("WORKBENCH_CONFLICT", "工作流已在画布修改，旧设计保留；读取最新草稿后通过 workflowId 开启新的流程设计。", 409);
  }
  private async seed(session: AgentBuilderSession, workflowId: string) {
    const draft = this.workflows.getDraft(workflowId), roles = new Map<string, { id: string; purpose: string; agentVersionId: string }>();
    const nodes = draft.nodes.map(node => {
      if (node.kind !== "builtin" || node.type !== "agent") return node;
      const version = this.versions.get(node.config.agentVersionId);
      let role = roles.get(version.id);
      if (!role) { role = { id: `role${roles.size + 1}`, purpose: version.description || version.name, agentVersionId: version.id }; roles.set(version.id, role); }
      return { ...node, config: { ...node.config, agentProfileId: `role:${role.id}`, agentVersionId: "" } };
    });
    return this.designs.update(session.id, session.revision, parseBuilderWorkflowDesign({ roles: [...roles.values()], draft: { ...draft, revision: 0, nodes }, openQuestions: [] }));
  }
  private result(task: WorkbenchTask, session: AgentBuilderSession, roleId?: unknown) {
    const design = session.workflowDesign;
    if (roleId !== undefined && !design?.roles.some(role => role.id === roleId)) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "流程角色不存在。", 404);
    const references = design?.roles.flatMap(role => role.agentVersionId ? [{ ...this.versions.get(role.agentVersionId), agentVersionId: role.agentVersionId }] : []) ?? [];
    const preview = design && previewBuilderWorkflowDesign(design, references);
    const nodes = design?.draft.nodes ?? [];
    // 给主助手可核对的交付来源，避免从同名输入字段推断输出内容。
    const outputs = nodes.flatMap(node => node.kind === "builtin" && node.type === "end" ? node.config.outputs.map(({ id, dataType, value }) => ({
      id, dataType, endNodeId: node.id,
      ...(value?.scope === "node-output" ? { source: value, sourceNodeLabel: nodes.find(source => source.id === value.nodeId)?.label }
        : value?.scope === "workflow-input" ? { source: value } : {}),
    })) : []).slice(0, 8);
    return { taskId: task.id, designSessionId: session.id, revision: session.revision, workflowDraftId: session.workflowDraftId,
      design: design && preview ? { name: design.draft.name, summary: design.draft.summary, openQuestions: design.openQuestions, outputs,
        canSaveDraft: preview.ok && design.openQuestions.length === 0 && design.roles.every(role => Boolean(role.agentVersionId)),
        roles: design.roles.map(role => role.id === roleId ? role : { id: role.id, purpose: role.purpose, agentVersionId: role.agentVersionId, name: role.plan?.name, modelId: role.plan?.modelId, testInputs: role.testInputs, needsAgent: Boolean(role.plan) }), nodes: design.draft.nodes.map(({ id, type, label }) => ({ id, type, label })), diagnostics: preview.diagnostics } : null };
  }
}
