import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { setTimeout as delay } from "node:timers/promises";
import { createHash, randomUUID } from "node:crypto";
import { stableSerialize } from "@orbit/workflow-core";
import { parseWorkbenchToolCall, WORKBENCH_RUN_LIMITS, WORKBENCH_TOOLS, WORKBENCH_TOOL_MAX_RETRIES, isWorkbenchToolId, type WorkbenchOperation, type WorkbenchWorkflowDraftSelection } from "@orbit/runtime-contracts";
import { WorkbenchRepository } from "./workbench.repository.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import { WorkbenchGrants, type WorkbenchGrant } from "./workbench-grants.service.js";
import { WorkflowDomainError } from "../workflows/workflows.errors.js";
import { WorkflowRunControlError } from "../workflow-runs/workflow-runs.errors.js";
import { WorkbenchToolRegistry } from "./workbench-tool-registry.js";
import { WorkbenchError } from "./workbench.errors.js";

function isTemporaryToolFailure(error: unknown) {
  const status = error instanceof WorkbenchError ? error.status
    : error instanceof WorkflowDomainError || error instanceof WorkflowRunControlError ? error.statusCode : undefined;
  if (status !== undefined) return [408, 429, 502, 503, 504].includes(status);
  if (error instanceof Error && error.name === "TimeoutError") return true;
  return error instanceof TypeError && error.message === "fetch failed";
}

/** 工具授权、稳定操作身份和结果日志；具体业务规则留在各领域 Service。 */
@Injectable()
export class WorkbenchOperations implements OnModuleInit {
  private readonly pending = new Set<Promise<WorkbenchOperation>>();
  constructor(
    @Inject(WorkbenchRepository) private readonly repository: WorkbenchRepository,
    @Inject(WorkbenchStateService) private readonly state: WorkbenchStateService,
    @Inject(WorkbenchGrants) private readonly grants: WorkbenchGrants,
    @Inject(WorkbenchToolRegistry) private readonly tools: WorkbenchToolRegistry,
  ) {}
  onModuleInit() {
    for (const operation of this.repository.unfinishedOperations()) {
      const isRead = isWorkbenchToolId(operation.tool) && WORKBENCH_TOOLS[operation.tool].effect === "read";
      this.state.recordOperation({ ...operation, status: isRead ? "failed" : "reconciliation_required", updatedAt: Date.now(), error: isRead
        ? { code: "WORKBENCH_INTERRUPTED", message: "服务中断，查询未完成。" }
        : { code: "WORKBENCH_RECONCILIATION_REQUIRED", message: "服务中断，操作结果待核对；不会自动重做。" } });
    }
  }
  /** 记录活动产品请求，停机时先等待已经开始的副作用与日志，再关闭数据库。 */
  async call(token: string | undefined, authorization: string | undefined, value: unknown) {
    const pending = this.execute(this.grants.require(token, authorization), value);
    this.pending.add(pending);
    void pending.then(() => this.pending.delete(pending), () => this.pending.delete(pending));
    return pending;
  }
  async drain() { await Promise.allSettled(this.pending); }
  /** 只由显式选择 CSV 的主回合发起。操作 ID 在当前会话内按回合固定。 */
  runSelectedSpace(scope: WorkbenchGrant) {
    const operationId = `space-${createHash("sha256").update(scope.turnId).digest("hex")}`;
    return this.execute(scope, { operationId, tool: "run_space_csv", arguments: {} }, true);
  }
  /** 右栏使用已确认的设计修订，复用对话工具的校验、写入与操作记录。 */
  saveSelectedWorkflowDraft(scope: WorkbenchGrant, selection: WorkbenchWorkflowDraftSelection) {
    const operationId = `draft-${createHash("sha256").update(scope.turnId).digest("hex")}`;
    return this.execute(scope, { operationId, tool: "save_workflow_design", arguments: selection });
  }
  /** 从右栏复跑已关联运行，沿用原输入校验和操作记录。 */
  replaySelectedWorkflowRun(scope: WorkbenchGrant, sourceRunId: string) {
    const operationId = `replay-${createHash("sha256").update(scope.turnId).digest("hex")}`;
    return this.execute(scope, { operationId, tool: "run_workflow", arguments: { sourceRunId } });
  }
  private async execute(scope: WorkbenchGrant, value: unknown, allowSpaceRun = false) {
    let call;
    try { call = parseWorkbenchToolCall(value); } catch { throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "产品调用不在允许目录或参数无效。"); }
    if (call.tool === "run_space_csv" && !allowSpaceRun) throw new WorkbenchError("WORKBENCH_FORBIDDEN", "请从主对话提交文件授权。", 403);
    const handler = this.tools.get(call.tool);
    if (!handler) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "当前未注册此产品工具。");
    this.active(scope);
    const turnScope = call.tool === "run_space_csv" ? scope.turnId : undefined;
    const fingerprint = createHash("sha256").update(stableSerialize({ tool: call.tool, arguments: call.arguments, ...(turnScope && { turnScope }) })).digest("hex");
    const existing = this.repository.operations(scope.sessionId).find(operation => operation.id === call.operationId);
    if (existing) {
      if (existing.turnId !== scope.turnId || existing.requestFingerprint !== fingerprint) throw new WorkbenchError("WORKBENCH_CONFLICT", "重复操作 ID 携带不同目标或参数。", 409);
      if (existing.status === "running") throw new WorkbenchError("WORKBENCH_BUSY", "原操作仍在执行，请查询状态。", 409);
      return existing;
    }
    // 新回合也不能把结果未知的相同写入当成新请求再做一次；读取仍可用于核对。
    const uncertain = WORKBENCH_TOOLS[call.tool].effect === "write" && this.repository.operations(scope.sessionId).find(operation => operation.status === "reconciliation_required" && operation.requestFingerprint === fingerprint);
    if (uncertain) return uncertain;
    const readOnly = WORKBENCH_TOOLS[call.tool].effect === "read";
    if (++scope.calls + scope.childUsage.toolCalls > WORKBENCH_RUN_LIMITS.maxToolCalls) throw new WorkbenchError("WORKBENCH_TOOL_LIMIT", "本轮产品工具调用达到上限。", 429);
    const now = Date.now();
    let operation: WorkbenchOperation = { id: call.operationId, sessionId: scope.sessionId, turnId: scope.turnId, tool: call.tool, requestFingerprint: fingerprint,
      ...(typeof call.arguments.taskId === "string" ? { taskId: call.arguments.taskId } : {}), arguments: call.arguments, reservedId: randomUUID(), status: "running", resources: [], createdAt: now, updatedAt: now };
    this.state.recordOperation(operation);
    let result: { data: Record<string, unknown>; resources: import("@orbit/runtime-contracts").WorkbenchResource[] } | undefined;
    try {
      for (;;) {
        this.active(scope);
        try {
          result = await handler(call, { scope, reservedId: operation.reservedId, resources: this.repository.resources(scope.sessionId) });
          break;
        } catch (error) {
          const retries = operation.retryCount ?? 0;
          if (!readOnly || retries >= WORKBENCH_TOOL_MAX_RETRIES || !isTemporaryToolFailure(error)) throw error;
          this.active(scope);
          operation = this.state.recordOperation({ ...operation, retryCount: retries + 1, updatedAt: Date.now() });
          await delay(250 * 2 ** retries, undefined, { signal: scope.controller.signal });
        }
      }
      // 调用已经产生真实副作用后必须保存结果，即使用户恰好停止；失败不伪装为回滚。
      return this.state.recordOperation({ ...operation, status: "succeeded", ...("taskId" in result.data && typeof result.data.taskId === "string" ? { taskId: result.data.taskId } : {}), result: result.data, resources: result.resources, updatedAt: Date.now() });
    } catch (error) {
      const expected = error instanceof WorkbenchError || error instanceof WorkflowDomainError || error instanceof WorkflowRunControlError || (error && typeof error === "object" && "code" in error && typeof error.code === "string" && /^(AGENT_(REVISION|CONFIGURATION|SKILL|VERSION)|WORKFLOW_RUN_INVALID)/.test(error.code));
      const status = readOnly || expected ? "failed" : "reconciliation_required";
      return this.state.recordOperation({ ...operation, status, result: { ...(result?.data ?? {}), executionUsage: { ...scope.childUsage } }, updatedAt: Date.now(), error: { code: error instanceof WorkbenchError ? error.code : error && typeof error === "object" && "code" in error && error.code === "AGENT_REVISION_CONFLICT" ? "WORKBENCH_CONFLICT" : "WORKBENCH_OPERATION_FAILED", message: error instanceof WorkbenchError ? error.message : readOnly && isTemporaryToolFailure(error) ? "查询暂时不可用，已达到重试上限。" : status === "failed" ? "产品操作未完成，请核对配置或修订。" : "操作结果暂不能确认，请核对资源；不会自动重做。" } });
    }
  }
  private active(scope: WorkbenchGrant) {
    scope.controller.signal.throwIfAborted();
    if (this.repository.turn(scope.sessionId, scope.turnId).status !== "running") throw new WorkbenchError("WORKBENCH_FORBIDDEN", "回合已结束，工具不能继续执行。", 403);
  }
}
