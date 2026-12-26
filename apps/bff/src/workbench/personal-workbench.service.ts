import { SpaceWorkflowData, type SpaceWorkflowDataSelection } from "../agent-spaces/space-workflow-data.js";
import { randomUUID } from "node:crypto";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { ORGANIZATION_MODEL_LIMITS, PERSONAL_WORKBENCH_FILE_MODEL, parseWorkbenchCreate, parseWorkbenchMessage, type WorkbenchTurn, type PersonalWorkbenchTextInput, type SpaceWorkflowRunReference } from "@orbit/runtime-contracts";
import { AgentSpaceAccess, AgentSpaceError } from "../agent-spaces/agent-space-access.js";
import { OrganizationSpaceWorkflows } from "../agent-spaces/organization-space-workflows.service.js";
import { WorkflowRunsService } from "../workflow-runs/workflow-runs.service.js";
import { WorkflowRunControlError } from "../workflow-runs/workflow-runs.errors.js";
import { AgentSpaceRuns } from "../agent-spaces/agent-space-runs.js";
import { OrganizationModelConnectionsService } from "../models/organization-model-connections.service.js";
import { AgentProxyService, getObject } from "../runtime-connection/agent-proxy.service.js";
import { requireTenantContext } from "../identity/tenant-context.js";
import { personalTenantId } from "../identity/organization-claims.js";
import { requireOrganizationPermission } from "../identity/organization-authorization.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import { WorkbenchError } from "./workbench.errors.js";

export const ORGANIZATION_WORKBENCH_SESSION = Symbol("organization workbench session");
/** Captures the exact authenticated browser session used for a background organization run. */
export type OrganizationWorkbenchSession = () => (() => boolean) | undefined;

/** SaaS 主会话执行受限文本或显式选择的空间任务。 */
@Injectable()
export class PersonalWorkbench {
  private readonly active = new Map<string, { controller?: AbortController; pending: Promise<void> }>();
  private closing = false;

  constructor(@Inject(WorkbenchStateService) private readonly state: WorkbenchStateService,
    @Inject(AgentSpaceAccess) private readonly access: AgentSpaceAccess,
    @Inject(SpaceWorkflowData) private readonly workflowData: SpaceWorkflowData,
    @Inject(AgentSpaceRuns) private readonly runs: AgentSpaceRuns,
    @Inject(OrganizationModelConnectionsService) private readonly models: OrganizationModelConnectionsService,
    @Inject(AgentProxyService) private readonly runtime: AgentProxyService,
    @Inject(ORGANIZATION_WORKBENCH_SESSION) private readonly organizationWorkbench: { capture?: OrganizationWorkbenchSession; csv: boolean },
    @Optional() @Inject(OrganizationSpaceWorkflows) private readonly workflowBindings?: OrganizationSpaceWorkflows,
    @Optional() @Inject(WorkflowRunsService) private readonly workflowRuns?: WorkflowRunsService) {}

  create(value: unknown) {
    let input;
    try { input = parseWorkbenchCreate(value); }
    catch { throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "主会话配置无效。"); }
    const organization = this.isOrganization();
    if (organization && (input.modelId !== PERSONAL_WORKBENCH_FILE_MODEL || !input.workspaceId)) {
      throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "组织会话需要选择工作区。");
    }
    if (input.modelId !== PERSONAL_WORKBENCH_FILE_MODEL) this.models.forUse(input.modelId);
    return this.state.create(input);
  }

  start(id: string, value: unknown) {
    if (this.closing) throw new WorkbenchError("WORKBENCH_UNAVAILABLE", "主助手正在停止。", 503);
    let input;
    try { input = parseWorkbenchMessage(value); }
    catch { throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "主会话消息参数无效。"); }
    if (input.saveWorkflowDraft) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "此入口不支持生成 Workflow 草稿。");
    if (input.replayWorkflowRun) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "此入口不支持复跑 Workflow 草稿。");
    const session = this.state.get(id);
    const organization = this.isOrganization();
    try {
      this.state.getTurn(id, input.turnId);
      return this.state.begin(id, input);
    } catch (error) {
      if (!(error instanceof WorkbenchError) || error.code !== "WORKBENCH_NOT_FOUND") throw error;
    }
    const spaceTask = input.spaceRun || input.workflowRun;
    if (spaceTask && !session.workspaceId) throw new WorkbenchError("WORKBENCH_SPACE_NOT_FOUND", "请先为当前会话选择工作区。", 404);
    let organizationAuthorized: (() => boolean) | undefined;
    if (organization) {
      if (!spaceTask) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "请明确选择空间 Workflow 或 CSV 任务。");
      organizationAuthorized = this.organizationWorkbench.capture?.();
      if (!organizationAuthorized?.()) throw new WorkbenchError("WORKBENCH_FORBIDDEN", "组织会话授权已失效。", 403);
    }
    if (this.active.size >= 10) throw new WorkbenchError("WORKBENCH_BUSY", "主助手并发回合已达到上限。", 429);
    if (input.workflowRun) {
      if (!organization || !this.workflowBindings || !this.workflowRuns) {
        throw new WorkbenchError("WORKBENCH_FORBIDDEN", "此工作台未启用空间 Workflow。", 403);
      }
      const binding = this.workflowBindings.requireRunnable(session.workspaceId!, input.workflowRun.versionId);
      const { inputs, data } = this.workflowData.prepare(session.workspaceId!, input.workflowRun);
      const reference = { ...binding, runId: randomUUID() };
      const accepted = this.state.begin(id, input, reference);
      const key = `${id}:${input.turnId}`;
      const pending = this.launchWorkflow(this.workflowRuns, accepted.turn, reference, inputs, data)
        .catch(() => console.error("Workbench Workflow launch receipt could not be recorded", { runId: reference.runId }))
        .finally(() => this.active.delete(key));
      this.active.set(key, { pending });
      return accepted;
    }
    if (session.workspaceId) this.access.require(session.workspaceId, input.spaceRun ? "run" : "read", organization);
    if (organization) {
      if (!this.organizationWorkbench.csv) throw new WorkbenchError("WORKBENCH_FORBIDDEN", "此工作台未启用空间 CSV。", 403);
      requireOrganizationPermission("model.use");
    }
    if (!input.spaceRun) {
      if (Buffer.byteLength(input.message) > ORGANIZATION_MODEL_LIMITS.promptBytes - 128) {
        throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "消息超过个人模型的输入上限，请缩短后重试。");
      }
      if (session.modelId === PERSONAL_WORKBENCH_FILE_MODEL) throw new WorkbenchError("WORKBENCH_MODEL_REQUIRED", "请创建使用个人模型的主会话，或选择 CSV 后运行。", 409);
      this.models.forUse(session.modelId);
    }
    const accepted = this.state.begin(id, input);
    const controller = new AbortController();
    const key = `${id}:${input.turnId}`;
    const pending = this.run(accepted.turn, session.workspaceId, controller.signal, organizationAuthorized)
      .finally(() => this.active.delete(key));
    this.active.set(key, { controller, pending });
    return accepted;
  }

  cancel(id: string, turnId: string) {
    if (this.state.getTurn(id, turnId).workflowRun) {
      throw new WorkbenchError("WORKBENCH_CONFLICT", "请在 Workflow 运行详情中取消。", 409);
    }
    const stopped = this.state.cancel(id, turnId);
    this.active.get(`${id}:${turnId}`)?.controller?.abort();
    return stopped;
  }

  /** 停止在途请求，剩余活动回合在下次启动时恢复为中断。 */
  async shutdown() {
    this.closing = true;
    for (const value of this.active.values()) value.controller?.abort(new WorkbenchError("WORKBENCH_INTERRUPTED", "主会话服务重启。", 503));
    await Promise.allSettled([...this.active.values()].map(value => value.pending));
  }

  private async launchWorkflow(runs: WorkflowRunsService, turn: WorkbenchTurn, reference: SpaceWorkflowRunReference, inputs?: Record<string, unknown>, data?: SpaceWorkflowDataSelection) {
    const { workflowId, versionId, runId } = reference;
    try {
      // 对话备注只留在私有回合；组织运行仅接收显式提交的参数。
      await runs.start({ workflowId, versionId, mode: "production", inputs }, runId, data);
    } catch (error) {
      const unconfirmed = error instanceof WorkflowRunControlError && error.code === "WORKFLOW_START_UNCONFIRMED";
      this.state.complete(turn.sessionId, turn.id, { error: unconfirmed
        ? { code: "WORKBENCH_WORKFLOW_START_UNCONFIRMED", message: "Workflow 启动待确认，请使用原运行 ID 核对。" }
        : { code: "WORKBENCH_WORKFLOW_START_FAILED", message: error instanceof WorkflowRunControlError
          ? error.message.slice(0, 400) : "Workflow 启动失败，请检查版本及运行配置。" } });
      return;
    }
    this.state.complete(turn.sessionId, turn.id, { reply: `已提交 ${reference.name} · v${reference.version}。请查看 Workflow 运行详情。` });
  }

  private isOrganization() {
    const actor = requireTenantContext();
    return actor.tenantId !== personalTenantId(actor.issuer, actor.subject);
  }

  private async run(turn: WorkbenchTurn, workspaceId: string | null | undefined, signal: AbortSignal, organizationAuthorized?: () => boolean) {
    const { id, sessionId, spaceRun } = turn;
    try {
      let reply: string;
      if (spaceRun && workspaceId) {
        const run = await this.runs.startFromConversation(workspaceId, { ...spaceRun, task: turn.message, requestId: randomUUID() }, { sessionId, turnId: id, signal, organizationAuthorized });
        if (run.status !== "succeeded" && run.status !== "waiting") {
          throw new WorkbenchError("WORKBENCH_SPACE_RUN_FAILED", `工作区运行未完成（${run.error ?? "SPACE_RUN_FAILED"}）。`, 409);
        }
        reply = run.status === "waiting" ? "已提交删除申请，等待空间所有者审批。" : "报表已保存到 Agent 空间，可以下载或在同一工作区的新对话中复用。";
      } else {
        const previous = this.state.get(sessionId).turns.filter(item => item.status === "succeeded" && !item.spaceRun && item.reply).slice(-3);
        const body: PersonalWorkbenchTextInput = { runId: randomUUID(), reference: turn.modelId,
          messages: [...previous.flatMap(item => [{ role: "user" as const, content: item.message }, { role: "assistant" as const, content: item.reply!.slice(0, 4000) }]), { role: "user", content: turn.message }],
        };
        const response = await this.runtime.proxyJson({ method: "POST", pathname: "/agent-space/chat", signal, timeoutMs: 100_000, body });
        const text = getObject(getObject(response.body).data).text;
        if (!response.ok || response.status !== 200 || typeof text !== "string" || !text.trim() || text.length > 20000) {
          throw new WorkbenchError("WORKBENCH_EXECUTION_FAILED", "个人模型未返回有效回复，请检查模型连接。", 502);
        }
        if (workspaceId) this.access.require(workspaceId, "read");
        reply = text;
      }
      if (!signal.aborted) this.state.complete(sessionId, id, { reply });
    } catch (error) {
      if (!signal.aborted) this.state.complete(sessionId, id, { error: {
        code: error instanceof WorkbenchError ? error.code : "WORKBENCH_EXECUTION_FAILED",
        message: error instanceof WorkbenchError || error instanceof AgentSpaceError ? error.message : "本轮执行未完成。",
      } });
    }
  }
}
