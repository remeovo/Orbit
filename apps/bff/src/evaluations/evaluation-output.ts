import { EVALUATION_AGENT_NODE, EVALUATION_DIALOGUE_OUTPUT, type EvaluationTurnEvidence, EVALUATION_TOOL_TRACE_OUTPUT, type EvaluationToolCall, type EvaluationTarget } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";

/** Agent 试跑包装了业务结果，Workflow 的顶层输出即评分对象。 */
export function evaluationOutput(kind: EvaluationTarget["kind"], run: Pick<WorkflowRunSnapshot, "output">) {
  return kind === "workflow" ? run.output : run.output?.result;
}

/** Read the bounded tool-call trace from the isolated Agent node, apart from business output. */
export function evaluationToolCalls(run: WorkflowRunSnapshot): EvaluationToolCall[] | undefined {
  const trace = run.nodeRuns[EVALUATION_AGENT_NODE]?.output?.[EVALUATION_TOOL_TRACE_OUTPUT];
  return Array.isArray(trace) ? trace : undefined;
}

/** Read completed dialogue turns from the node result or from an early terminal failure. */
export function evaluationDialogue(run: WorkflowRunSnapshot) {
  const agent = run.nodeRuns[EVALUATION_AGENT_NODE];
  const failure = agent?.error?.details ?? run.error?.details;
  const evidence = agent?.output?.[EVALUATION_DIALOGUE_OUTPUT] ?? failure?.[EVALUATION_DIALOGUE_OUTPUT];
  const turns = Array.isArray(evidence) ? evidence as EvaluationTurnEvidence[] : undefined;
  const failedTurn = typeof failure?.failedTurn === "number" ? failure.failedTurn : undefined;
  return { turns, failedTurn };
}
