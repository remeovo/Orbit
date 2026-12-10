/** 配置助手单轮保护上限；HTTP、上下文选择、工具与 UI 共用，不接受模型或浏览器覆盖。 */
export const BUILDER_RUN_LIMITS = Object.freeze({
  timeoutMs: 60_000, maxSteps: 8, maxToolCalls: 12, maxSummaryCalls: 8, maxModelCalls: 16,
  maxReservedTokens: 256_000, maxOutputTokens: 4096, workflowOutputTokens: 8192, summaryOutputTokens: 4096, maxOutputChars: 20_000,
});
/** calls 表示已进入 SDK 模型步骤，可能包含失败请求；SDK 内部网络重试不重复计作步骤。 */
export type BuilderPhaseUsage = { calls: number; completedCalls: number; knownUsageCalls: number; inputTokens?: number; outputTokens?: number };
/** 累计观测快照；tokens 只合计完整报告用量的调用，未报告或未结束的调用保持未知。 */
export type BuilderRunProgress = { generation: BuilderPhaseUsage; summary: BuilderPhaseUsage; reservedTokens: number; contextWindowTokens: number };
export type BuilderEndReason = "completed" | "cancelled" | "interrupted" | "timeout" | "step_limit" | "tool_limit" | "resource_limit" | "context_limit" | "output_limit" | "configuration" | "save_failed" | "model_failed" | "execution_failed";

/** 将产品状态和错误码映射为稳定结束原因，不从模型自由文本推断。 */
export function builderEndReason(status: string, code?: string): BuilderEndReason | undefined {
  if (status === "running") return undefined;
  if (status === "succeeded") return "completed";
  if (status === "cancelled") return "cancelled";
  if (status === "interrupted") return "interrupted";
  if (code === "BUILDER_TIMEOUT") return "timeout";
  if (code === "BUILDER_STEP_LIMIT") return "step_limit";
  if (code === "BUILDER_TOOL_LIMIT") return "tool_limit";
  if (code === "BUILDER_RESOURCE_LIMIT") return "resource_limit";
  if (code === "BUILDER_CONTEXT_LIMIT") return "context_limit";
  if (["BUILDER_OUTPUT_LIMIT", "BUILDER_OUTPUT_TRUNCATED"].includes(code ?? "")) return "output_limit";
  if (["BUILDER_PROFILE_CHANGED", "BUILDER_PROFILE_INVALID", "BUILDER_MODEL_UNAVAILABLE", "BUILDER_INVALID"].includes(code ?? "")) return "configuration";
  if (code === "BUILDER_SAVE_FAILED") return "save_failed";
  if (["BUILDER_MODEL_FAILED", "BUILDER_EMPTY_RESPONSE", "BUILDER_CONTEXT_FAILED"].includes(code ?? "")) return "model_failed";
  return "execution_failed";
}
/** 校验跨端累计统计，不接受正文、凭据或不可能的调用数。 */
export function parseBuilderRunProgress(value: unknown): BuilderRunProgress {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("执行统计无效。");
  const d = value as Record<string, unknown>;
  if (Object.keys(d).some(key => !["generation", "summary", "reservedTokens", "contextWindowTokens"].includes(key))
    || !Number.isSafeInteger(d.reservedTokens) || Number(d.reservedTokens) < 0 || Number(d.reservedTokens) > BUILDER_RUN_LIMITS.maxReservedTokens
    || !Number.isSafeInteger(d.contextWindowTokens) || Number(d.contextWindowTokens) < 8192 || Number(d.contextWindowTokens) > 128000) throw new Error("执行预算统计无效。");
  const phase = (value: unknown, limit: number): BuilderPhaseUsage => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("模型调用统计无效。");
    const p = value as Record<string, unknown>;
    if (Object.keys(p).some(key => !["calls", "completedCalls", "knownUsageCalls", "inputTokens", "outputTokens"].includes(key))
      || ["calls", "completedCalls", "knownUsageCalls"].some(key => !Number.isSafeInteger(p[key]) || Number(p[key]) < 0)
      || Number(p.calls) > limit || Number(p.completedCalls) > Number(p.calls) || Number(p.knownUsageCalls) > Number(p.completedCalls)) throw new Error("模型调用统计无效。");
    for (const key of ["inputTokens", "outputTokens"]) {
      if (Number(p.knownUsageCalls) > 0 ? !Number.isSafeInteger(p[key]) || Number(p[key]) < 0 : p[key] !== undefined) throw new Error("模型用量统计无效。");
    }
    return { calls: Number(p.calls), completedCalls: Number(p.completedCalls), knownUsageCalls: Number(p.knownUsageCalls), ...(Number(p.knownUsageCalls) > 0 ? { inputTokens: Number(p.inputTokens), outputTokens: Number(p.outputTokens) } : {}) };
  };
  const generation = phase(d.generation, BUILDER_RUN_LIMITS.maxSteps), summary = phase(d.summary, BUILDER_RUN_LIMITS.maxSummaryCalls);
  if (generation.calls + summary.calls > BUILDER_RUN_LIMITS.maxModelCalls) throw new Error("模型调用总数无效。");
  return { generation, summary, reservedTokens: Number(d.reservedTokens), contextWindowTokens: Number(d.contextWindowTokens) };
}
