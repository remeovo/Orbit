import { assertWorkflowJsonBudget } from "@orbit/workflow-core";
import type { EvaluationToolCall } from "./evaluation-tools.js";

export const EVALUATION_FOLLOW_UP_LIMIT = 3;
export const EVALUATION_TURN_OUTPUT_BYTES = 16 * 1024;
export const EVALUATION_DIALOGUE_OUTPUT = "evaluationDialogue";

/** One completed model turn before grading, with its own independent tool trace. */
export type EvaluationTurnEvidence = { output: Record<string, unknown>; toolCalls: EvaluationToolCall[] | null };

/** Validate scripted user inputs at the dataset and trusted Runtime boundaries. */
export function parseEvaluationFollowUps(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || !value.length || value.length > EVALUATION_FOLLOW_UP_LIMIT) {
    throw new TypeError(`多轮用例需要 1 至 ${EVALUATION_FOLLOW_UP_LIMIT} 次追问。`);
  }
  assertWorkflowJsonBudget(value, 32 * 1024);
  return value.map(input => {
    if (!input || typeof input !== "object" || Array.isArray(input) || !Object.keys(input).length) throw new TypeError("追问需要非空输入对象。");
    return input as Record<string, unknown>;
  });
}
