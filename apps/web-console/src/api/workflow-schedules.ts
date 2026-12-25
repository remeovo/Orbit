import type { WorkflowScheduleInput, WorkflowScheduleView } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "./client";

const path = "/api/workflow-schedules";

/** Schedule management for a published Workflow in the local workbench. */
export const workflowSchedulesApi = {
  async list(workflowId: string, signal: AbortSignal) {
    return (await requestJson<{ data: WorkflowScheduleView[] }>(`${path}?${new URLSearchParams({ workflowId })}`, { signal })).data;
  },
  create(input: WorkflowScheduleInput) {
    return requestJson(path, jsonRequest("POST", input));
  },
  update(id: string, status: WorkflowScheduleView["status"]) {
    return requestJson(`${path}/${encodeURIComponent(id)}`, jsonRequest("PATCH", { status }));
  },
  remove(id: string) {
    return requestJson(`${path}/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  run(id: string, requestId: string) {
    return requestJson(`${path}/${encodeURIComponent(id)}/run`, jsonRequest("POST", { requestId }));
  },
};
