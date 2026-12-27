import type { WorkflowRegressionConfiguration, WorkflowRegressionEvent } from "@orbit/workflow-core";
import { ApiRequestError, fetchResponse, jsonRequest, readJsonResponse, requestJson } from "./client";

const path = (id: string) => `/api/workflows/${encodeURIComponent(id)}/regression`;

/** 读取服务端用例与发布门禁状态。 */
export async function fetchWorkflowRegression(id: string, signal: AbortSignal) {
  const { data } = await requestJson<{ data: WorkflowRegressionConfiguration | null }>(path(id), { signal });
  return data;
}

/** 保存用例。内容或基准变化会清除最近一次判定。 */
export async function saveWorkflowRegression(id: string, expectedRevision: number, text: string, baselineVersionId?: string) {
  const { data } = await requestJson<{ data: WorkflowRegressionConfiguration }>(path(id), jsonRequest("PUT", { expectedRevision, text, baselineVersionId }));
  return data;
}

/** 等待服务端回归的最终判定，同时接收各用例的运行快照。 */
export async function runWorkflowRegression(id: string, expectedRevision: number, suiteId: string, signal: AbortSignal,
  onEvent: (event: Exclude<WorkflowRegressionEvent, { type: "error" }>) => void) {
  const response = await fetchResponse(`${path(id)}/run`, { ...jsonRequest("POST", { expectedRevision, suiteId }), signal });
  if (!response.ok) await readJsonResponse(response);
  if (!response.body || !response.headers.get("Content-Type")?.includes("application/x-ndjson")) {
    throw new ApiRequestError("发布前回归响应格式无效。", 502, "WORKFLOW_REGRESSION_ERROR", {});
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const event = JSON.parse(line) as WorkflowRegressionEvent;
        if (event.type === "error") throw new ApiRequestError(event.message, event.status, event.code, {});
        onEvent(event);
        if (event.type === "result" || event.type === "stopped") return;
      }
    }
    throw new ApiRequestError("发布前回归连接中断。", 502, "WORKFLOW_REGRESSION_ERROR", {});
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** 请求停止当前批次，最终结果仍以事件流为准。 */
export async function stopWorkflowRegression(id: string, attemptId: string) {
  await requestJson(`${path(id)}/stop`, jsonRequest("POST", { attemptId }));
}
