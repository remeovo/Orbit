import type { EvaluationCase } from "./evaluations.js";

/** A failed candidate sample and the original case it was scored against. */
export type EvaluationCaseSource = {
  evaluationId: string;
  runId: string;
  caseIndex: number;
  sampleIndex: number;
  versionId: string;
  version: number;
};

export type RegressionSetEntry = { id: string; item: EvaluationCase; source: EvaluationCaseSource };
export type RegressionSetSummary = { id: string; name: string; revision: number; caseCount: number };
export type RegressionSetVersionRef = { id: string; setId: string; name: string; version: number };
export type RegressionSetVersionSummary = RegressionSetVersionRef & { revision: number; caseCount: number; publishedAt: number };
/** A published snapshot keeps the exact cases and their provenance. */
export type RegressionSetVersion = RegressionSetVersionSummary & { entries: RegressionSetEntry[] };
export type RegressionSetDraft = RegressionSetSummary & { entries: RegressionSetEntry[]; versions: RegressionSetVersionSummary[] };
