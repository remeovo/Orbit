import { assertWorkflowInputBudget, stableSerialize, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { UserInputError } from "../../../../lib/errors/error-factory";

export const WORKFLOW_REGRESSION_LIMIT = 8;
export const WORKFLOW_REGRESSION_TEXT_LIMIT = 65_536;

/** 一条回归用例固定业务输入，并按完整 JSON 输出或 Runtime 错误码判定。 */
export type RegressionCase = { name: string; inputs: Record<string, unknown> } & (
  { expected: Record<string, unknown>; expectedError?: never } | { expected?: never; expectedError: string }
);

/** 结果只带对比所需的运行字段，完整轨迹在运行历史中。 */
export type RegressionRun = Pick<WorkflowRunSnapshot, "id" | "status" | "output" | "error"> | {
  id?: never; status: "rejected"; output?: never; error: NonNullable<WorkflowRunSnapshot["error"]>;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/** 一次校验所有用例，任何输入无效都在启动首条运行前报错。 */
export function parseRegressionCases(text: string): RegressionCase[] {
  if (text.length > WORKFLOW_REGRESSION_TEXT_LIMIT) throw new UserInputError("回归用例内容过长。");
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw new UserInputError("回归用例需要是有效的 JSON。"); }
  if (!Array.isArray(value) || value.length > WORKFLOW_REGRESSION_LIMIT) {
    throw new UserInputError(`用例需要是 JSON 数组，最多 ${WORKFLOW_REGRESSION_LIMIT} 条。`);
  }
  const names = new Set<string>();
  return value.map((item, index) => {
    if (!isObject(item) || Object.keys(item).some(key => !["name", "inputs", "expected", "expectedError"].includes(key))) {
      throw new UserInputError(`第 ${index + 1} 条用例包含无效字段。`);
    }
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!name || name.length > 80) throw new UserInputError(`第 ${index + 1} 条用例名称必填且最多 80 字。`);
    if (names.has(name)) throw new UserInputError(`用例重名：${name}。`);
    names.add(name);
    if (!isObject(item.inputs)) throw new UserInputError(`${name} 的输入必须是 JSON 对象。`);
    assertWorkflowInputBudget(item.inputs);
    const output = Object.hasOwn(item, "expected");
    if (output === Object.hasOwn(item, "expectedError")) throw new UserInputError(`${name} 只能填写 expected 或 expectedError 中的一项。`);
    if (output && isObject(item.expected)) {
      assertWorkflowInputBudget(item.expected);
      return { name, inputs: item.inputs, expected: item.expected };
    }
    if (!output && typeof item.expectedError === "string" && item.expectedError.trim() && item.expectedError.length <= 120) {
      return { name, inputs: item.inputs, expectedError: item.expectedError.trim() };
    }
    throw new UserInputError(`${name} 的 expected 须为 JSON 对象，expectedError 须为有效错误码。`);
  });
}

/** 判定输出、执行失败和明确的输入拒绝，等待审批或取消继续显示实际状态。 */
export function evaluateRegressionRun(test: RegressionCase, run: RegressionRun): "passed" | "failed" | "incomplete" {
  if (run.status !== "succeeded" && run.status !== "failed" && run.status !== "rejected") return "incomplete";
  const matches = test.expectedError !== undefined ? run.status !== "succeeded" && run.error?.code === test.expectedError
    : run.status === "succeeded" && run.output !== undefined && stableSerialize(run.output) === stableSerialize(test.expected);
  return matches ? "passed" : "failed";
}

/** 比较两边实际终态和输出，键顺序不构成差异，数组顺序保留。 */
export function compareRegressionRuns(baseline?: RegressionRun, draft?: RegressionRun): "same" | "changed" | "incomplete" {
  const comparable = ["succeeded", "failed", "rejected"];
  if (!baseline || !draft || !comparable.includes(baseline.status) || !comparable.includes(draft.status)) return "incomplete";
  const matches = baseline.status === draft.status && (baseline.status === "succeeded"
    ? stableSerialize(baseline.output ?? null) === stableSerialize(draft.output ?? null) : baseline.error?.code === draft.error?.code);
  return matches ? "same" : "changed";
}
