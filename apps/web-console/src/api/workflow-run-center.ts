import type { WorkflowRunCenterFilter, WorkflowRunCenterPage } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "./client";
import { workflowRun } from "./workflows";

/** 读取当前页的跨流程运行摘要。 */
export async function fetchWorkflowRunCenter(filter: WorkflowRunCenterFilter, cursor: string | undefined, signal: AbortSignal) {
  const params = new URLSearchParams({ limit: "20" });
  if (filter.status) params.set("status", filter.status);
  if (filter.mode) params.set("mode", filter.mode);
  if (filter.workflowId) params.set("workflowId", filter.workflowId);
  if (cursor) params.set("cursor", cursor);
  return (await requestJson<{ data: WorkflowRunCenterPage }>(`/api/workflow-runs/activity?${params}`, { signal })).data;
}

/** 使用同一确认请求 ID 提交原版本和输入的重跑。 */
export async function retryWorkflowRun(sourceId: string, requestId: string) {
  const { data } = await requestJson<{ data: unknown }>(`/api/workflow-runs/${encodeURIComponent(sourceId)}/retry`, jsonRequest("POST", { requestId }));
  return workflowRun(data);
}
