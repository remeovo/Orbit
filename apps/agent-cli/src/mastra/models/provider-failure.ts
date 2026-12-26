/** 由 Runtime 写入固定 Workflow Agent 的内部上下文，控制供应商故障恢复。 */
export const WORKFLOW_MODEL_FAILURE_CONTROL = "orbit.workflow.modelFailureControl";

const modelFailures = {
  rateLimited: { code: "WORKFLOW_AGENT_MODEL_RATE_LIMITED", message: "模型供应商暂时限流。" },
  unavailable: { code: "WORKFLOW_AGENT_MODEL_UNAVAILABLE", message: "模型供应商暂时不可用。" },
  access: { code: "WORKFLOW_AGENT_MODEL_ACCESS_DENIED", message: "模型供应商拒绝请求，请检查连接凭据或账户额度。" },
} as const;

/** 仅根据 SDK 的 HTTP 状态识别故障，保留 Retry-After，不返回请求或响应正文。 */
export function classifyWorkflowModelFailure(error: unknown, now = Date.now()) {
  for (let depth = 0; depth < 6 && error && typeof error === "object"; depth++) {
    const status = "statusCode" in error ? error.statusCode : undefined;
    if (typeof status === "number" && Number.isInteger(status)) {
      if (status === 401 || status === 402 || status === 403) return { ...modelFailures.access, details: { status } };
      if (status === 429 || (status >= 500 && status <= 599)) {
        const headers = "responseHeaders" in error ? error.responseHeaders : undefined;
        const header = headers && typeof headers === "object" ? Object.entries(headers)
          .find(([key]) => key.toLowerCase() === "retry-after")?.[1] : undefined;
        const after = typeof header === "string" ? header.trim() : "";
        const retryAt = !after ? NaN : /^\d+$/.test(after) ? now + Number(after) * 1_000 : Date.parse(after);
        return { ...(status === 429 ? modelFailures.rateLimited : modelFailures.unavailable), details: {
          status, ...(retryAt > now && Number.isFinite(new Date(retryAt).getTime()) ? { retryAt } : {}),
        } };
      }
    }
    error = "cause" in error ? error.cause : undefined;
  }
}

/** 验证恢复投影使用固定的供应商故障类型。 */
export function workflowModelRetryReason(code: string | undefined) {
  if (code === modelFailures.rateLimited.code) return "rate-limited" as const;
  if (code === modelFailures.unavailable.code) return "unavailable" as const;
}

/** 判断此错误是否已按 Workflow 的模型故障策略分类。 */
export function isControlledWorkflowModelFailure(code: string | undefined): boolean {
  return code === modelFailures.access.code || workflowModelRetryReason(code) !== undefined;
}
