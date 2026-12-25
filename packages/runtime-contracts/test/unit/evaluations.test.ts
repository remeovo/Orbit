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
  expect(evaluationGate({ target: parseEvaluationInput(input).target, results: [baseline, candidate], total: 2, completed: 2 })).toBe("blocked");
  expect(evaluationGate({ target: parseEvaluationInput(input).target, results: [baseline, { ...candidate, status: "running" }], total: 2, completed: 1 })).toBe("pending");
  expect(evaluationGate({ target: parseEvaluationInput(input).target, results: [baseline, { ...candidate, status: "cancelled" }], total: 2, completed: 2 })).toBe("inconclusive");
});

const singleTarget = { kind: "agent", mode: "single", id: "agent-1", candidate: "v1" } as const;

it("validates single-version acceptance independently of comparison targets", () => {
  expect(parseEvaluationInput({ ...input, target: singleTarget }).target).toEqual(singleTarget);
  expect(() => parseEvaluationInput({ ...input, target: { ...singleTarget, kind: "workflow" } })).toThrow(/仅 Agent/);
  expect(() => parseEvaluationInput({ ...input, target: { ...singleTarget, baseline: "v2" } })).toThrow(/基线/);
});

it("requires every single-version acceptance case to pass", () => {
  const result: EvaluationResult = { caseIndex: 0, arm: "candidate", runId: "acceptance", status: "passed" };
  const report = { target: singleTarget, total: 1, completed: 1 };
  expect(evaluationGate({ ...report, results: [result] })).toBe("passed");
  expect(evaluationGate({ ...report, results: [{ ...result, status: "failed" }] })).toBe("blocked");
  for (const status of ["execution_error", "scoring_error", "cancelled"] as const) {
    expect(evaluationGate({ ...report, results: [{ ...result, status }] })).toBe("inconclusive");
  }
  expect(evaluationGate({ ...report, completed: 0, results: [{ ...result, status: "queued" }] })).toBe("pending");
});
