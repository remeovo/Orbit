import { describe, expect, it } from "vitest";
import { evaluationGate, evaluationGateDecision, parseEvaluationInput, scoreEvaluationCase, type EvaluationResult } from "../../src/evaluations.js";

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

it("compares repeated samples by case pass rate, independent of sample order", () => {
  const target = parseEvaluationInput(input).target;
  const results: EvaluationResult[] = [
    { caseIndex: 0, sampleIndex: 0, arm: "baseline", runId: "a1", status: "passed" },
    { caseIndex: 0, sampleIndex: 0, arm: "candidate", runId: "b1", status: "failed" },
    { caseIndex: 0, sampleIndex: 1, arm: "baseline", runId: "a2", status: "failed" },
    { caseIndex: 0, sampleIndex: 1, arm: "candidate", runId: "b2", status: "passed" },
  ];
  const report = { target, samplesPerCase: 2, results, total: 4, completed: 4 };
  expect(evaluationGate({ ...report, completed: 2, results: results.slice(0, 2) })).toBe("pending");
  expect(evaluationGate(report)).toBe("passed");
  expect(evaluationGate({ ...report, results: results.map(row => row.runId === "b2" ? { ...row, status: "failed" } : row) })).toBe("blocked");
  expect(evaluationGate({ ...report, results: results.map(row => row.runId === "b2" ? { ...row, status: "execution_error" } : row) })).toBe("inconclusive");
});

it("validates repetition count and the total number of planned runs", () => {
  expect(parseEvaluationInput({ ...input, samplesPerCase: 3 }).samplesPerCase).toBe(3);
  expect(() => parseEvaluationInput({ ...input, samplesPerCase: null })).toThrow(/采样次数/);
  expect(() => parseEvaluationInput({ ...input, samplesPerCase: 6 })).toThrow(/采样次数/);
  const cases = Array.from({ length: 30 }, (_, i) => ({ ...input.dataset.cases[0], name: String(i) }));
  expect(() => parseEvaluationInput({ ...input, samplesPerCase: 2, dataset: { ...input.dataset, cases } })).toThrow(/90/);
});

it("validates gate rules and rejects comparison thresholds in single-version mode", () => {
  expect(parseEvaluationInput({ ...input, gatePolicy: { minCandidatePassPercent: 75, maxCaseDropPoints: 25 } }).gatePolicy)
    .toEqual({ version: 1, minCandidatePassPercent: 75, maxCaseDropPoints: 25 });
  for (const gatePolicy of [null, { minCandidatePassPercent: 0 }, { minCandidatePassPercent: 90.5 },
    { minCandidatePassPercent: "95" }, { maxCaseDropPoints: 101 }, { version: 2 }, { maxDrop: 10 }]) {
    expect(() => parseEvaluationInput({ ...input, gatePolicy })).toThrow(/门禁/);
  }
  expect(() => parseEvaluationInput({ ...input, target: singleTarget, gatePolicy: { maxCaseDropPoints: 0 } })).toThrow(/门禁/);
});

it("applies a minimum pass rate at the boundary without treating unscored runs as successes", () => {
  const statuses = ["passed", "failed", "passed", "passed"] as const;
  const results = statuses.map((status, caseIndex): EvaluationResult => ({ caseIndex, arm: "candidate", status, runId: `${caseIndex}` }));
  const report = { target: singleTarget, results, total: 4, completed: 4, gatePolicy: { version: 1, minCandidatePassPercent: 75 } as const };
  expect(evaluationGate(report)).toBe("passed");
  const unavailable = { ...results[3]!, status: "execution_error" } as const;
  expect(evaluationGate({ ...report, results: [...results.slice(0, 3), unavailable] })).toBe("inconclusive");
  expect(evaluationGate({ ...report, completed: 3, results: [...results.slice(0, 3), { ...unavailable, status: "running" }] })).toBe("pending");
  expect(evaluationGate({ ...report, results: [...results.slice(0, 3), unavailable], gatePolicy: { ...report.gatePolicy, minCandidatePassPercent: 76 } })).toBe("blocked");
});

it("combines overall quality and per-case drop using percentage points", () => {
  const results: EvaluationResult[] = [
    { caseIndex: 0, arm: "baseline", runId: "b1", status: "passed" },
    { caseIndex: 0, arm: "candidate", runId: "c1", status: "passed" },
    { caseIndex: 0, arm: "control", runId: "n1", status: "execution_error" },
    { caseIndex: 0, arm: "baseline", runId: "b2", status: "passed" },
    { caseIndex: 0, arm: "candidate", runId: "c2", status: "failed" },
    { caseIndex: 0, arm: "control", runId: "n2", status: "passed" },
  ];
  const target = parseEvaluationInput({ ...input, target: { ...input.target, kind: "skill", skillId: "sample" } }).target;
  const report = { target, results, total: 6, completed: 6, samplesPerCase: 2 };
  expect(evaluationGate({ ...report, gatePolicy: { version: 1, maxCaseDropPoints: 50 } })).toBe("passed");
  expect(evaluationGateDecision({ ...report, gatePolicy: { version: 1, minCandidatePassPercent: 51, maxCaseDropPoints: 49 } })).toMatchObject({
    gate: "blocked", violations: [
      { rule: "candidate_pass_rate", minimumPercent: 51, bestPossiblePercent: 50, scored: 2, total: 2 },
      { rule: "case_pass_rate_drop", caseIndex: 0, maxDropPoints: 49, baselinePercent: 100, candidatePercent: 50 },
    ],
  });
});

it("scores exact tool arguments and zero-call requirements independently of the final answer", () => {
  const [item] = parseEvaluationInput({ ...input, dataset: { ...input.dataset, cases: [{ ...input.dataset.cases[0],
    toolFixtures: [{ toolId: "lookup_record", description: "Look up a record", output: { owner: null } }],
    assertions: [{ kind: "tool_call", toolId: "lookup_record", count: 1, args: { id: "A", limit: 1 } },
      { kind: "tool_call", toolId: "lookup_record", count: 0, args: { id: "B" } }],
  }] } }).dataset.cases;
  expect(scoreEvaluationCase(item!, {}, [{ toolId: "lookup_record", args: { limit: 1, id: "A" } }]))
    .toMatchObject([{ passed: true, actual: 1 }, { passed: true, actual: 0 }]);
  expect(scoreEvaluationCase(item!, {}, [{ toolId: "lookup_record", args: { id: "B" } }]))
    .toMatchObject([{ passed: false, actual: 0 }, { passed: false, actual: 1 }]);
  expect(() => scoreEvaluationCase(item!, {})).toThrow();
  expect(() => parseEvaluationInput({ ...input, target: { ...input.target, kind: "workflow" }, dataset: { ...input.dataset, cases: [item] } }))
    .toThrow(/Agent/);
  expect(() => parseEvaluationInput({ ...input, dataset: { ...input.dataset, cases: [{ ...item, toolFixtures: [] }] } })).toThrow(/夹具/);
});

it("preserves scripted follow-ups, checks their own input, and budgets model turns", () => {
  const item = { ...input.dataset.cases[0], assertions: [], followUps: [{ inputs: { correction: "改由王昕执行。" },
    assertions: [{ kind: "quote", path: ["evidence"], input: "correction" }] }] };
  const experiment = { ...input, dataset: { ...input.dataset, cases: [item] } };
  expect(parseEvaluationInput(experiment).dataset.cases[0]).toEqual(item);
  expect(() => parseEvaluationInput({ ...experiment, target: { ...input.target, kind: "workflow" } })).toThrow(/多轮/);
  expect(() => parseEvaluationInput({ ...experiment, dataset: { ...input.dataset, cases: [{ ...item, followUps: [] }] } })).toThrow(/追问/);
  const cases = Array.from({ length: 16 }, (_value, index) => ({ ...item, name: `多轮 ${index + 1}` }));
  expect(() => parseEvaluationInput({ ...experiment, dataset: { ...input.dataset, cases }, samplesPerCase: 3 })).toThrow(/90/);
});
