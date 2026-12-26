import { describe, expect, it } from "vitest";
import { compareRegressionRuns, evaluateRegressionRun, parseRegressionCases } from "../../../src/contracts/regression.js";

const good = { name: "正常", inputs: { amount: 30 }, expected: { total: 30, summary: { a: true, b: [] } } };
const invalid = { name: "缺列", inputs: {}, expectedError: "WORKFLOW_INVALID_INPUT" };

describe("Workflow regression cases", () => {
  it("validates the whole suite before starting, with an exact output or error code per case", () => {
    expect(parseRegressionCases(JSON.stringify([good, invalid]))).toEqual([good, invalid]);
    expect(() => parseRegressionCases(JSON.stringify([good, { ...invalid, expected: {} }]))).toThrow(/只能填写/);
    expect(() => parseRegressionCases(JSON.stringify([good, { ...good, name: "无效输入", inputs: [] }]))).toThrow(/输入必须/);
    expect(() => parseRegressionCases(JSON.stringify([good, good]))).toThrow(/重名/);
    expect(() => parseRegressionCases("[")).toThrow(/有效的 JSON/);
  });

  it("compares outputs by value, ignoring object key order and preserving array order", () => {
    const baseline = { id: "v1", status: "succeeded" as const, output: { total: 30, summary: { b: [], a: true } } };
    const draft = { id: "draft", status: "succeeded" as const, output: { summary: { a: true, b: [] }, total: 30 } };
    expect(evaluateRegressionRun(good, draft)).toBe("passed");
    expect(compareRegressionRuns(baseline, draft)).toBe("same");
    expect(compareRegressionRuns({ ...baseline, output: { rows: [1, 2] } }, { ...draft, output: { rows: [2, 1] } })).toBe("changed");
    expect(compareRegressionRuns(baseline, { id: "other", status: "waiting" })).toBe("incomplete");
  });

  it("matches an expected business approval without relying on generated interrupt IDs", () => {
    const expectedApproval = { nodeId: "confirm", displayFields: { review: { ruleId: "LB-14" } } };
    const [test] = parseRegressionCases(JSON.stringify([{ name: "冲突", inputs: {}, expectedApproval }]));
    const waiting = { id: "run-1", status: "waiting" as const, waiting: { nodeId: "confirm", reason: "waiting", waiting: {
      kind: "approval" as const, interruptId: "pause-1", approvalRequestId: "pause-1", deadline: 100,
      displayFields: [{ id: "review", label: "冲突", value: { ruleId: "LB-14" } }], decisionSchema: { type: "object" as const },
    } } };
    const metadata = waiting.waiting.waiting;
    const second = { ...waiting, id: "run-2", waiting: { ...waiting.waiting, waiting: { ...metadata, interruptId: "pause-2", approvalRequestId: "pause-2", deadline: 200 } } };
    const wrong = { ...second, waiting: { ...second.waiting, waiting: { ...metadata, displayFields: [{ id: "review", label: "冲突", value: { ruleId: "LB-03" } }] } } };
    expect(test).toEqual({ name: "冲突", inputs: {}, expectedApproval });
    expect(evaluateRegressionRun(test!, waiting)).toBe("passed");
    expect(evaluateRegressionRun(test!, wrong)).toBe("failed");
    expect(evaluateRegressionRun(test!, { ...waiting, output: { leaked: true } })).toBe("failed");
    expect(evaluateRegressionRun(test!, { id: "run-3", status: "succeeded", output: {} })).toBe("failed");
    expect(compareRegressionRuns(waiting, second, test)).toBe("same");
    expect(compareRegressionRuns(waiting, wrong, test)).toBe("changed");
    expect(compareRegressionRuns(waiting, { id: "run-3", status: "failed" }, test)).toBe("changed");
    expect(compareRegressionRuns(waiting, second)).toBe("incomplete");
    expect(() => parseRegressionCases(JSON.stringify([{ ...good, expectedApproval }]))).toThrow(/只能填写/);
    expect(() => parseRegressionCases(JSON.stringify([{ name: "空节点", inputs: {}, expectedApproval: { nodeId: " " } }]))).toThrow(/nodeId/);
  });

  it("matches an expected Runtime error while incomplete runs stay unevaluated", () => {
    expect(evaluateRegressionRun(invalid, { id: "failed", status: "failed", error: { code: invalid.expectedError, message: "缺列" } })).toBe("passed");
    expect(evaluateRegressionRun(good, { id: "other", status: "waiting" })).toBe("incomplete");
    expect(evaluateRegressionRun(good, { id: "bad", status: "succeeded", output: {} })).toBe("failed");
  });
});
