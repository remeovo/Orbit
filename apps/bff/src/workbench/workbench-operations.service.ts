import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { stableSerialize } from "@orbit/workflow-core";
import { parseWorkbenchToolCall, WORKBENCH_WORKFLOW_TOOL_IDS, WORKBENCH_SKILL_TOOL_IDS, WORKBENCH_RUN_LIMITS, WORKBENCH_TOOLS, type WorkbenchOperation } from "@orbit/runtime-contracts";
import { WorkbenchRepository } from "./workbench.repository.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import { WorkbenchGrants, type WorkbenchGrant } from "./workbench-grants.service.js";
import { WorkflowDomainError } from "../workflows/workflows.errors.js";
import { WorkflowRunControlError } from "../workflow-runs/workflow-runs.errors.js";
import { WorkbenchAgentTools } from "./workbench-agent-tools.service.js";
import { WorkbenchTaskTools } from "./workbench-task-tools.service.js";
import { WorkbenchWorkflowTools } from "./workbench-workflow-tools.service.js";
import { WorkbenchSkillTools } from "./workbench-skill-tools.service.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 工具授权、稳定操作身份和结果日志；具体业务规则留在各领域 Service。 */
@Injectable()
export class WorkbenchOperations implements OnModuleInit {
  private readonly pending = new Set<Promise<WorkbenchOperation>>();
  constructor(
    @Inject(WorkbenchRepository) private readonly repository: WorkbenchRepository,
    @Inject(WorkbenchStateService) private readonly state: WorkbenchStateService,
    @Inject(WorkbenchGrants) private readonly grants: WorkbenchGrants,
    @Inject(WorkbenchAgentTools) private readonly agent: WorkbenchAgentTools,
    @Inject(WorkbenchTaskTools) private readonly task: WorkbenchTaskTools,
    @Inject(WorkbenchWorkflowTools) private readonly workflow: WorkbenchWorkflowTools,
    @Inject(WorkbenchSkillTools) private readonly skill: WorkbenchSkillTools,
  ) {}
  onModuleInit() {
    for (const operation of this.repository.unfinishedOperations()) this.state.recordOperation({ ...operation, status: "reconciliation_required", updatedAt: Date.now(), error: { code: "WORKBENCH_RECONCILIATION_REQUIRED", message: "服务中断，操作结果待核对；不会自动重做。" } });
  }
  /** 记录活动产品请求，停机时先等待已经开始的副作用与日志，再关闭数据库。 */
  call(token: string | undefined, authorization: string | undefined, value: unknown) {
    const pending = this.execute(token, authorization, value);
    this.pending.add(pending);
    void pending.then(() => this.pending.delete(pending), () => this.pending.delete(pending));
    return pending;
  }
  async drain() { await Promise.allSettled(this.pending); }
  private async execute(token: string | undefined, authorization: string | undefined, value: unknown) {
    const scope = this.grants.require(token, authorization);
    let call;
    try { call = parseWorkbenchToolCall(value); } catch { throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "产品调用不在允许目录或参数无效。"); }
    this.active(scope);
    const fingerprint = createHash("sha256").update(stableSerialize({ tool: call.tool, arguments: call.arguments })).digest("hex");
    const existing = this.repository.operations(scope.sessionId).find(operation => operation.id === call.operationId);
    if (existing) {
      if (existing.turnId !== scope.turnId || existing.requestFingerprint !== fingerprint) throw new WorkbenchError("WORKBENCH_CONFLICT", "重复操作 ID 携带不同目标或参数。", 409);
      if (existing.status === "running") throw new WorkbenchError("WORKBENCH_BUSY", "原操作仍在执行，请查询状态。", 409);
      return existing;
    }
    // 新回合也不能把结果未知的相同写入当成新请求再做一次；读取仍可用于核对。
    const uncertain = WORKBENCH_TOOLS[call.tool].effect === "write" && this.repository.operations(scope.sessionId).find(operation => operation.status === "reconciliation_required" && operation.requestFingerprint === fingerprint);
    if (uncertain) return uncertain;
    if (++scope.calls + scope.childUsage.toolCalls > WORKBENCH_RUN_LIMITS.maxToolCalls) throw new WorkbenchError("WORKBENCH_TOOL_LIMIT", "本轮产品工具调用达到上限。", 429);
    const now = Date.now();
    const operation: WorkbenchOperation = { id: call.operationId, sessionId: scope.sessionId, turnId: scope.turnId, tool: call.tool, requestFingerprint: fingerprint,
      ...(typeof call.arguments.taskId === "string" ? { taskId: call.arguments.taskId } : {}), arguments: call.arguments, reservedId: randomUUID(), status: "running", resources: [], createdAt: now, updatedAt: now };
    this.state.recordOperation(operation);
    let result: { data: Record<string, unknown>; resources: import("@orbit/runtime-contracts").WorkbenchResource[] } | undefined;
    try {
      this.active(scope);
      result = WORKBENCH_SKILL_TOOL_IDS.some(id => id === call.tool) ? await this.skill.execute(call, scope) : WORKBENCH_WORKFLOW_TOOL_IDS.some(id => id === call.tool) ? await this.workflow.execute(call, operation.reservedId, scope) : ["select_task", "design_agent", "get_agent_design", "save_agent_design", "abandon_agent_design"].includes(call.tool)
        ? await this.task.execute(call, operation.reservedId, scope)
        : await this.agent.execute(call, operation.reservedId, this.repository.resources(scope.sessionId), scope.controller.signal);
      // 调用已经产生真实副作用后必须保存结果，即使用户恰好停止；失败不伪装为回滚。
      return this.state.recordOperation({ ...operation, status: "succeeded", ...("taskId" in result.data && typeof result.data.taskId === "string" ? { taskId: result.data.taskId } : {}), result: result.data, resources: result.resources, updatedAt: Date.now() });
    } catch (error) {
      const expected = error instanceof WorkbenchError || error instanceof WorkflowDomainError || error instanceof WorkflowRunControlError || (error && typeof error === "object" && "code" in error && typeof error.code === "string" && /^(AGENT_(REVISION|CONFIGURATION|SKILL|VERSION)|WORKFLOW_RUN_INVALID)/.test(error.code));
      const status = expected ? "failed" : "reconciliation_required";
      return this.state.recordOperation({ ...operation, status, result: { ...(result?.data ?? {}), executionUsage: { ...scope.childUsage } }, updatedAt: Date.now(), error: { code: error instanceof WorkbenchError ? error.code : error && typeof error === "object" && "code" in error && error.code === "AGENT_REVISION_CONFLICT" ? "WORKBENCH_CONFLICT" : "WORKBENCH_OPERATION_FAILED", message: error instanceof WorkbenchError ? error.message : status === "failed" ? "产品操作未完成，请核对配置或修订。" : "操作结果暂不能确认，请核对资源；不会自动重做。" } });
    }
  }
  private active(scope: WorkbenchGrant) {
    scope.controller.signal.throwIfAborted();
    if (this.repository.turn(scope.sessionId, scope.turnId).status !== "running") throw new WorkbenchError("WORKBENCH_FORBIDDEN", "回合已结束，工具不能继续执行。", 403);
  }
}
