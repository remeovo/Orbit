import type { EvaluationReport, EvaluationResult, EvaluationTarget } from "./evaluations.js";

/** Rules frozen with an evaluation. Drop is measured in percentage points per case. */
export type EvaluationGatePolicy = {
  version: 1;
  minCandidatePassPercent?: number;
  maxCaseDropPoints?: number;
};

export type EvaluationGateStatus = "pending" | "blocked" | "inconclusive" | "passed";
export type EvaluationGateViolation =
  | { rule: "candidate_pass_rate"; minimumPercent: number; bestPossiblePercent: number; scored: number; total: number }
  | { rule: "case_pass_rate_drop"; caseIndex: number; maxDropPoints: number; baselinePercent: number; candidatePercent: number };

/** A gate verdict with the effective rules and the evidence that blocked it. */
export type EvaluationGateDecision = { gate: EvaluationGateStatus; policy: EvaluationGatePolicy; violations: EvaluationGateViolation[] };

type GateReport = Pick<EvaluationReport, "target" | "results" | "total" | "completed" | "samplesPerCase" | "gatePolicy">;

/** Default settings also define the semantics of records created before policies existed. */
export function defaultEvaluationGatePolicy(target: Pick<EvaluationTarget, "mode">): EvaluationGatePolicy {
  return target.mode === "single" ? { version: 1, minCandidatePassPercent: 100 } : { version: 1, maxCaseDropPoints: 0 };
}

/** Validate rule names and normalize omitted thresholds before saving the policy. */
export function parseEvaluationGatePolicy(value: unknown, target: Pick<EvaluationTarget, "mode">): EvaluationGatePolicy {
  const defaults = defaultEvaluationGatePolicy(target);
  if (value === undefined) return defaults;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("门禁规则需要 JSON 对象。");
  const { version = 1, minCandidatePassPercent, maxCaseDropPoints, ...unknown } = value as Record<string, unknown>;
  if (version !== 1 || Object.keys(unknown).length) throw new TypeError("门禁规则包含未知字段或版本。");
  if (minCandidatePassPercent !== undefined && (typeof minCandidatePassPercent !== "number" || !Number.isInteger(minCandidatePassPercent)
      || minCandidatePassPercent < 1 || minCandidatePassPercent > 100)) throw new TypeError("门禁的候选最低通过率须为 1 至 100 的整数。");
  if (maxCaseDropPoints !== undefined && (target.mode === "single" || typeof maxCaseDropPoints !== "number" || !Number.isInteger(maxCaseDropPoints)
      || maxCaseDropPoints < 0 || maxCaseDropPoints > 100)) throw new TypeError("门禁的单例最大降幅仅用于版本对比，须为 0 至 100 的整数。");
  return { ...defaults, ...(minCandidatePassPercent === undefined ? {} : { minCandidatePassPercent }),
    ...(maxCaseDropPoints === undefined ? {} : { maxCaseDropPoints }) };
}

function scored(result: EvaluationResult) { return result.status === "passed" || result.status === "failed"; }

function casePassCounts(results: readonly EvaluationResult[], samples: number) {
  const baseline = results.filter(result => result.arm === "baseline" && scored(result));
  const candidate = results.filter(result => result.arm === "candidate" && scored(result));
  if (baseline.length !== samples || candidate.length !== samples) return undefined;
  return { before: baseline.filter(result => result.status === "passed").length,
    after: candidate.filter(result => result.status === "passed").length };
}

/** Compare only cases with all planned samples scored for both versions. */
export function evaluationCaseChange(results: readonly EvaluationResult[], samplesPerCase = 1) {
  const counts = casePassCounts(results, samplesPerCase);
  if (!counts) return "unconfirmed";
  const difference = counts.after - counts.before;
  return difference < 0 ? "regressed" : difference > 0 ? "improved" : "unchanged";
}

/** Use scored results to prove failure. Incomplete evidence can never prove a pass. */
export function evaluationGateDecision(report: GateReport): EvaluationGateDecision {
  const policy = report.gatePolicy ?? defaultEvaluationGatePolicy(report.target);
  const violations: EvaluationGateViolation[] = [];
  const relevant = report.results.filter(result => result.arm !== "control");
  const { minCandidatePassPercent, maxCaseDropPoints } = policy;
  if (minCandidatePassPercent !== undefined) {
    const candidate = relevant.filter(result => result.arm === "candidate");
    const failed = candidate.filter(result => result.status === "failed").length;
    const total = report.total / (report.target.mode === "single" ? 1 : report.target.kind === "skill" ? 3 : 2);
    // Even if every unscored sample passed, confirmed failures still cap the rate.
    const best = total - failed;
    if (best * 100 < minCandidatePassPercent * total) {
      violations.push({ rule: "candidate_pass_rate", minimumPercent: minCandidatePassPercent, bestPossiblePercent: best * 100 / total,
        scored: candidate.filter(scored).length, total });
    }
  }
  if (maxCaseDropPoints !== undefined) {
    const samples = report.samplesPerCase ?? 1;
    const groups = new Map<number, EvaluationResult[]>();
    for (const result of relevant) {
      const group = groups.get(result.caseIndex);
      if (group) group.push(result);
      else groups.set(result.caseIndex, [result]);
    }
    for (const [caseIndex, results] of groups) {
      const counts = casePassCounts(results, samples);
      if (!counts) continue;
      const { before, after } = counts;
      if ((before - after) * 100 > maxCaseDropPoints * samples) {
        violations.push({ rule: "case_pass_rate_drop", caseIndex, maxDropPoints: maxCaseDropPoints,
          baselinePercent: before * 100 / samples, candidatePercent: after * 100 / samples });
      }
    }
  }
  const gate = violations.length ? "blocked" : report.completed !== report.total ? "pending"
    : relevant.some(result => !scored(result)) ? "inconclusive" : "passed";
  return { gate, policy, violations };
}

/** Return the gate status for callers that need no diagnostic detail. */
export function evaluationGate(report: GateReport): EvaluationGateStatus {
  return evaluationGateDecision(report).gate;
}
