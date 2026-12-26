import type { BrowserWorkflowRun } from "@orbit/runtime-contracts";
import { requestJson, type OrganizationRequestScope } from "../../api/client";

/** 读取真实状态及可信发起人，用于展示自审批限制。 */
export async function fetchOrganizationRun(runId: string, scope: OrganizationRequestScope, signal?: AbortSignal) {
  const response = await requestJson<{ data: BrowserWorkflowRun }>(`/api/workflow-runs/${encodeURIComponent(runId)}`, { signal }, scope);
  return response.data;
}
