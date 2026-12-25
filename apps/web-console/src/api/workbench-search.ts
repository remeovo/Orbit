import type { WorkbenchSearchInput, WorkbenchSearchResult } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "./client";

/** 在本地工作台检索标题，查询词只进入请求体。 */
export function searchWorkbench(input: WorkbenchSearchInput, signal: AbortSignal) {
  return requestJson<WorkbenchSearchResult>("/api/search/query", { ...jsonRequest("POST", input), signal });
}
