import { describe, expect, it } from "vitest";
import { evaluationGate, parseEvaluationInput, scoreEvaluationCase, type EvaluationResult } from "../../src/evaluations.js";

const input = {
  name: "行动项版本对比", target: { kind: "agent", id: "agent-1", baseline: "v1", candidate: "v2" },
  dataset: { name: "会议纪要", cases: [{ name: "未指定负责人", inputs: { notes: "请整理台账" }, assertions: [
    { kind: "equals", path: ["owner"], expected: null },
    { kind: "quote", path: ["evidence"], input: "notes" },
  ] }] },
};

describe("evaluation assertions", () => {
  it("checks null separately from a missing field and verifies source quotes", () => {
    const [item] = parseEvaluationInput(input).dataset.cases;
    expect(scoreEvaluationCase(item!, { owner: null, evidence: "整理台账" }).every(check => check.passed)).toBe(true);
    expect(scoreEvaluationCase(item!, { evidence: "未出现的引文" }).map(check => check.passed)).toEqual([false, false]);
  });

  it("rejects ambiguous datasets and broken source references before dispatch", () => {
    expect(() => parseEvaluationInput({ ...input, dataset: { ...input.dataset, cases: [...input.dataset.cases, ...input.dataset.cases] } })).toThrow(/用例名称重复/);
    expect(() => parseEvaluationInput({ ...input, dataset: { ...input.dataset, cases: [{ ...input.dataset.cases[0], inputs: {} }] } })).toThrow(/原文字段/);
  });
});


it("fails a regressed pair and separates an interrupted candidate from a quality failure", () => {
  const baseline: EvaluationResult = { caseIndex: 0, arm: "baseline", runId: "before", status: "passed" };
  const candidate: EvaluationResult = { caseIndex: 0, arm: "candidate", runId: "after", status: "failed" };
  expect(evaluationGate({ results: [baseline, candidate], total: 2, completed: 2 })).toBe("blocked");
  expect(evaluationGate({ results: [baseline, { ...candidate, status: "running" }], total: 2, completed: 1 })).toBe("pending");
  expect(evaluationGate({ results: [baseline, { ...candidate, status: "cancelled" }], total: 2, completed: 2 })).toBe("inconclusive");
});
