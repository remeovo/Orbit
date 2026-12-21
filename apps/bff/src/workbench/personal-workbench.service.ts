import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { ORGANIZATION_MODEL_LIMITS, PERSONAL_WORKBENCH_FILE_MODEL, parseWorkbenchCreate, parseWorkbenchMessage, type WorkbenchTurn, type PersonalWorkbenchTextInput } from "@orbit/runtime-contracts";
import { AgentSpaceAccess, AgentSpaceError } from "../agent-spaces/agent-space-access.js";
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

/** SaaS 主会话执行受限文本或显式选择的空间 CSV，不装配本地工作台工具。 */
@Injectable()
export class PersonalWorkbench {
  private readonly active = new Map<string, { controller: AbortController; pending: Promise<void> }>();
  private closing = false;

  constructor(@Inject(WorkbenchStateService) private readonly state: WorkbenchStateService,
    @Inject(AgentSpaceAccess) private readonly access: AgentSpaceAccess,
    @Inject(AgentSpaceRuns) private readonly runs: AgentSpaceRuns,
    @Inject(OrganizationModelConnectionsService) private readonly models: OrganizationModelConnectionsService,
    @Inject(AgentProxyService) private readonly runtime: AgentProxyService,
    @Inject(ORGANIZATION_WORKBENCH_SESSION) private readonly captureOrganizationSession: OrganizationWorkbenchSession | null) {}

  create(value: unknown) {
    let input;
    try { input = parseWorkbenchCreate(value); }
    catch { throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "主会话配置无效。"); }
    const organization = this.isOrganization();
    if (organization && (input.modelId !== PERSONAL_WORKBENCH_FILE_MODEL || !input.workspaceId)) {
      throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "组织会话需要选择工作区，仅支持空间 CSV 任务。");
    }
    if (input.modelId !== PERSONAL_WORKBENCH_FILE_MODEL) this.models.forUse(input.modelId);
    return this.state.create(input);
  }

  start(id: string, value: unknown) {
    if (this.closing) throw new WorkbenchError("WORKBENCH_UNAVAILABLE", "主助手正在停止。", 503);
    let input;
    try { input = parseWorkbenchMessage(value); }
    catch { throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "主会话消息参数无效。"); }
    const session = this.state.get(id);
    const organization = this.isOrganization();
    try {
      this.state.getTurn(id, input.turnId);
      return this.state.begin(id, input);
    } catch (error) {
      if (!(error instanceof WorkbenchError) || error.code !== "WORKBENCH_NOT_FOUND") throw error;
    }
    if (input.spaceRun && !session.workspaceId) throw new WorkbenchError("WORKBENCH_SPACE_NOT_FOUND", "请先为当前会话选择工作区。", 404);
    if (session.workspaceId) this.access.require(session.workspaceId, input.spaceRun ? "run" : "read", organization);
    let organizationAuthorized: (() => boolean) | undefined;
    if (organization) {
      if (!input.spaceRun) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "组织会话需要明确选择 CSV。");
      requireOrganizationPermission("model.use");
      organizationAuthorized = this.captureOrganizationSession?.();
      if (!organizationAuthorized?.()) throw new WorkbenchError("WORKBENCH_FORBIDDEN", "组织会话授权已失效。", 403);
    }
    if (!input.spaceRun) {
      if (Buffer.byteLength(input.message) > ORGANIZATION_MODEL_LIMITS.promptBytes - 128) {
        throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "消息超过个人模型的输入上限，请缩短后重试。");
      }
      if (session.modelId === PERSONAL_WORKBENCH_FILE_MODEL) throw new WorkbenchError("WORKBENCH_MODEL_REQUIRED", "请创建使用个人模型的主会话，或选择 CSV 后运行。", 409);
      this.models.forUse(session.modelId);
    }
    if (this.active.size >= 10) throw new WorkbenchError("WORKBENCH_BUSY", "主助手并发回合已达到上限。", 429);
    const accepted = this.state.begin(id, input);
    const controller = new AbortController();
    const key = `${id}:${input.turnId}`;
    const pending = this.run(accepted.turn, session.workspaceId, controller.signal, organizationAuthorized)
      .finally(() => this.active.delete(key));
    this.active.set(key, { controller, pending });
    return accepted;
  }

  cancel(id: string, turnId: string) {
    const stopped = this.state.cancel(id, turnId);
    this.active.get(`${id}:${turnId}`)?.controller.abort();
    return stopped;
  }

  /** 停止在途请求，剩余活动回合在下次启动时恢复为中断。 */
  async shutdown() {
    this.closing = true;
    for (const value of this.active.values()) value.controller.abort(new WorkbenchError("WORKBENCH_INTERRUPTED", "主会话服务重启。", 503));
    await Promise.allSettled([...this.active.values()].map(value => value.pending));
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
