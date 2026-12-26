import type { EvaluationEvidence, EvaluationHistoryPage, EvaluationInput, EvaluationReport, EvaluationRetestInput, RegressionEvaluationInput } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "./client";

const path = "/api/evaluations";

/** Local evaluation experiments and case reports. */
export const evaluationsApi = {
  async history(signal: AbortSignal, before?: string) {
    const query = before ? `?before=${encodeURIComponent(before)}` : "";
    return (await requestJson<{ data: EvaluationHistoryPage }>(`${path}/history${query}`, { signal })).data;
  },
  async get(id: string, signal: AbortSignal) {
    return (await requestJson<{ data: EvaluationReport }>(`${path}/${encodeURIComponent(id)}`, { signal })).data;
  },
  async evidence(id: string, signal: AbortSignal) {
    return (await requestJson<{ data: EvaluationEvidence }>(`${path}/${encodeURIComponent(id)}/evidence`, { signal })).data;
  },
  async cancel(id: string) {
    return (await requestJson<{ data: EvaluationReport }>(`${path}/${encodeURIComponent(id)}/cancel`, { method: "POST" })).data;
  },
  async retest(id: string, input: EvaluationRetestInput) {
    return (await requestJson<{ data: EvaluationReport }>(`${path}/${encodeURIComponent(id)}/retest`, jsonRequest("POST", input))).data;
  },
  async create(input: EvaluationInput | RegressionEvaluationInput) {
    return (await requestJson<{ data: EvaluationReport }>(path, jsonRequest("POST", input))).data;
  },
};
