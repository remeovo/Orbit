import { assertWorkflowInputBudget, stableSerialize, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { UserInputError } from "../../../../lib/errors/error-factory";

export const WORKFLOW_REGRESSION_LIMIT = 8;
export const WORKFLOW_REGRESSION_TEXT_LIMIT = 65_536;

type ExpectedApproval = { nodeId: string; displayFields?: Record<string, unknown> };

/** 一条回归用例固定业务输入，并断言完整输出、错误码或人工审批暂停。 */
export type RegressionCase = { name: string; inputs: Record<string, unknown> } & (
  { expected: Record<string, unknown>; expectedError?: never; expectedApproval?: never }
  | { expected?: never; expectedError: string; expectedApproval?: never }
  | { expected?: never; expectedError?: never; expectedApproval: ExpectedApproval }
);

/** 结果只带对比所需的运行字段，完整轨迹在运行历史中。 */
export type RegressionRun = Pick<WorkflowRunSnapshot, "id" | "status" | "output" | "error" | "waiting"> | {
  id?: never; status: "rejected"; output?: never; waiting?: never; error: NonNullable<WorkflowRunSnapshot["error"]>;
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
    if (!isObject(item) || Object.keys(item).some(key => !["name", "inputs", "expected", "expectedError", "expectedApproval"].includes(key))) {
      throw new UserInputError(`第 ${index + 1} 条用例包含无效字段。`);
    }
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!name || name.length > 80) throw new UserInputError(`第 ${index + 1} 条用例名称必填且最多 80 字。`);
    if (names.has(name)) throw new UserInputError(`用例重名：${name}。`);
    names.add(name);
    if (!isObject(item.inputs)) throw new UserInputError(`${name} 的输入必须是 JSON 对象。`);
    assertWorkflowInputBudget(item.inputs);
    const output = Object.hasOwn(item, "expected");
    const assertions = ["expected", "expectedError", "expectedApproval"].filter(key => Object.hasOwn(item, key));
    if (assertions.length !== 1) throw new UserInputError(`${name} 只能填写 expected、expectedError 或 expectedApproval 中的一项。`);
    if (assertions[0] === "expectedApproval") {
      const approval = item.expectedApproval;
      if (!isObject(approval) || Object.keys(approval).some(key => key !== "nodeId" && key !== "displayFields")
        || typeof approval.nodeId !== "string" || !approval.nodeId.trim()) {
        throw new UserInputError(`${name} 的 expectedApproval 须包含审批节点 nodeId。`);
      }
      if (Object.hasOwn(approval, "displayFields") && !isObject(approval.displayFields)) {
        throw new UserInputError(`${name} 的 expectedApproval.displayFields 须为按字段 ID 索引的对象。`);
      }
      const displayFields = isObject(approval.displayFields) ? approval.displayFields : undefined;
      if (displayFields) assertWorkflowInputBudget(displayFields);
      return { name, inputs: item.inputs, expectedApproval: { nodeId: approval.nodeId.trim(), ...(displayFields && { displayFields }) } };
    }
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

function approvalDetails(run: RegressionRun) {
  const waiting = run.waiting?.waiting;
  if (run.status !== "waiting" || waiting?.kind !== "approval") return;
  return {
    nodeId: run.waiting?.nodeId,
    displayFields: Object.fromEntries(waiting.displayFields.map(({ id, value }) => [id, value])),
    decisionSchema: waiting.decisionSchema,
  };
}

/** 预期审批时校验暂停节点和公开业务内容，并要求尚无交付。 */
export function evaluateRegressionRun(test: RegressionCase, run: RegressionRun): "passed" | "failed" | "incomplete" {
  const expectedApproval = test.expectedApproval;
  if (expectedApproval && run.status === "waiting") {
    const actual = approvalDetails(run);
    const matches = actual?.nodeId === expectedApproval.nodeId && run.output === undefined
      && Object.entries(expectedApproval.displayFields ?? {}).every(([id, value]) => (
        Object.hasOwn(actual.displayFields, id) && stableSerialize(actual.displayFields[id]) === stableSerialize(value)
      ));
    return matches ? "passed" : "failed";
  }
  if (run.status !== "succeeded" && run.status !== "failed" && run.status !== "rejected") return "incomplete";
  if (expectedApproval) return "failed";
  const matches = test.expectedError !== undefined ? run.status !== "succeeded" && run.error?.code === test.expectedError
    : run.status === "succeeded" && run.output !== undefined && stableSerialize(run.output) === stableSerialize(test.expected);
  return matches ? "passed" : "failed";
}

/** 比较终态输出或显式预期的审批点，忽略运行生成的审批标识和截止时间。 */
export function compareRegressionRuns(baseline?: RegressionRun, draft?: RegressionRun, test?: RegressionCase): "same" | "changed" | "incomplete" {
  const comparable = ["succeeded", "failed", "rejected", ...(test?.expectedApproval ? ["waiting"] : [])];
  if (!baseline || !draft || !comparable.includes(baseline.status) || !comparable.includes(draft.status)) return "incomplete";
  if (baseline.status !== draft.status) return "changed";
  if (baseline.status === "waiting") {
    const before = approvalDetails(baseline), after = approvalDetails(draft);
    if (!before || !after) return "incomplete";
    return stableSerialize(before) === stableSerialize(after)
      && stableSerialize(baseline.output ?? null) === stableSerialize(draft.output ?? null) ? "same" : "changed";
  }
  const matches = baseline.status === "succeeded"
    ? stableSerialize(baseline.output ?? null) === stableSerialize(draft.output ?? null) : baseline.error?.code === draft.error?.code;
  return matches ? "same" : "changed";
}
