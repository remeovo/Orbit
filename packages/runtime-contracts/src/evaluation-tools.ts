import { assertWorkflowJsonBudget } from "@orbit/workflow-core";

/** Test-only replacement for an allowlisted tool. The result is plain JSON data. */
export type EvaluationToolFixture = { toolId: string; description: string; output: unknown };
/** Normalized tool request observed in one model run, in emission order. */
export type EvaluationToolCall = { toolId: string; args: unknown };
/** Count requests to one tool, optionally limited to an exact JSON argument object. */
export type EvaluationToolAssertion = { kind: "tool_call"; toolId: string; count: number; args?: Record<string, unknown> };
export const EVALUATION_TOOL_TRACE_LIMIT = 32;
export const EVALUATION_TOOL_TRACE_BYTES = 16 * 1024;
export const EVALUATION_TOOL_TRACE_OUTPUT = "evaluationToolCalls";
export const EVALUATION_AGENT_NODE = "agent";

export function isEvaluationToolId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value)
    && !["__proto__", "constructor", "prototype"].includes(value);
}

/** Validate at both the dataset and internal Runtime request boundaries. */
export function parseEvaluationToolFixtures(value: unknown): EvaluationToolFixture[] {
  assertWorkflowJsonBudget(value, 32 * 1024);
  if (!Array.isArray(value) || value.length > 12) throw new TypeError("工具夹具需要 0 至 12 项。");
  const ids = new Set<string>();
  return value.map(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new TypeError("工具夹具必须是对象。");
    const { toolId, description, output, ...extra } = entry as Record<string, unknown>;
    if (!isEvaluationToolId(toolId) || ids.has(toolId) || typeof description !== "string" || !description.trim() || description.trim().length > 300
        || output === undefined || Object.keys(extra).length) throw new TypeError("工具夹具需要唯一的工具 ID、说明和 JSON 返回值。");
    ids.add(toolId);
    return { toolId, description: description.trim(), output };
  });
}

/** Identify the first published tool that could reach a live system without a fixture. */
export function missingEvaluationToolFixture(allowedToolIds: readonly string[], fixtures?: readonly EvaluationToolFixture[]) {
  return allowedToolIds.find(id => !fixtures?.some(fixture => fixture.toolId === id));
}
