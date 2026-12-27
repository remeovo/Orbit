import type { EvaluationCase, EvaluationCaseSource, RegressionSetDraft, RegressionSetSummary,
  RegressionSetVersion, RegressionSetVersionSummary } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "./client";

const path = "/api/evaluations/regression-sets";
type CaptureSource = Pick<EvaluationCaseSource, "evaluationId" | "runId">;

/** Local regression drafts, publication and frozen versions. */
export const regressionSetsApi = {
  async list(signal?: AbortSignal) {
    return (await requestJson<{ data: RegressionSetSummary[] }>(path, { signal })).data;
  },
  async draft(id: string, signal: AbortSignal) {
    return (await requestJson<{ data: RegressionSetDraft }>(`${path}/${encodeURIComponent(id)}`, { signal })).data;
  },
  async versions(signal: AbortSignal) {
    return (await requestJson<{ data: RegressionSetVersionSummary[] }>(`${path}/versions`, { signal })).data;
  },
  async version(id: string, signal: AbortSignal) {
    return (await requestJson<{ data: RegressionSetVersion }>(`${path}/versions/${encodeURIComponent(id)}`, { signal })).data;
  },
  async create(name: string, source?: CaptureSource) {
    return (await requestJson<{ data: RegressionSetDraft }>(path, jsonRequest("POST", { name, source }))).data;
  },
  async add(id: string, source: CaptureSource) {
    return (await requestJson<{ data: RegressionSetDraft }>(`${path}/${encodeURIComponent(id)}/cases`, jsonRequest("POST", source))).data;
  },
  async edit(id: string, entryId: string, revision: number, item: EvaluationCase) {
    return (await requestJson<{ data: RegressionSetDraft }>(`${path}/${encodeURIComponent(id)}/cases/${encodeURIComponent(entryId)}`,
      jsonRequest("PUT", { revision, item }))).data;
  },
  async publish(id: string, revision: number) {
    return (await requestJson<{ data: RegressionSetVersion }>(`${path}/${encodeURIComponent(id)}/versions`, jsonRequest("POST", { revision }))).data;
  },
};
