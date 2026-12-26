import type { EvaluationTarget } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";

/** Agent 试跑包装了业务结果，Workflow 的顶层输出即评分对象。 */
export function evaluationOutput(kind: EvaluationTarget["kind"], run: Pick<WorkflowRunSnapshot, "output">) {
  return kind === "workflow" ? run.output : run.output?.result;
}
