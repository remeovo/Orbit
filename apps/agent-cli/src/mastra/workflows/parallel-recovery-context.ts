import type { WorkflowExecutionEventIdentity } from "@orbit/workflow-core";
import type { RequestContext } from "@mastra/core/request-context";

/** 仅在已核实的本机 Parallel 容器重试中注入，作用域绑定产品 run 和容器。 */
export const WORKFLOW_PARALLEL_RECOVERY = "orbit.workflow.recovery.parallel";

/** 发给 Mastra prepare / merge 的最小分支恢复信息。 */
export type ParallelRecoveryPlan = {
  runId: string;
  nodeId: string;
  attempts: Record<string, number>;
  retained: Record<string, {
    nodeId: string;
    outputs: Record<string, unknown>;
    identity: WorkflowExecutionEventIdentity;
  }>;
};

/** 恢复计划不能影响其他运行或同名容器。 */
export function parallelRecoveryPlan(context: RequestContext, runId: string, nodeId: string) {
  const value = context.get(WORKFLOW_PARALLEL_RECOVERY) as ParallelRecoveryPlan | undefined;
  return value?.nodeId === nodeId && value.runId === runId ? value : undefined;
}
