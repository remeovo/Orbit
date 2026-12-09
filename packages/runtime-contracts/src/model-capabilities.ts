/** 显式配置的模型能力，未知保持未知；本地检查不证明供应商账户余额或在线状态。 */
export type ModelCapabilities = {
  tools: "supported" | "unsupported" | "unknown";
  contextWindowTokens?: number;
  configuration: "ready" | "invalid";
  reason?: string;
};
/** 供 BFF/Web 使用的公开能力投影，不含凭据、目录路径或供应商 SDK。 */
export type ModelCapabilityEntry = { reference: string; capabilities: ModelCapabilities };

/** 读取跨端能力元数据，不将畸形字段当成可执行许可。 */
export function parseModelCapabilities(value: unknown): ModelCapabilities {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("模型能力信息无效。");
  const d = value as Record<string, unknown>;
  if (!["supported", "unsupported", "unknown"].includes(String(d.tools)) || !["ready", "invalid"].includes(String(d.configuration))
    || (d.contextWindowTokens !== undefined && (!Number.isSafeInteger(d.contextWindowTokens) || Number(d.contextWindowTokens) < 1 || Number(d.contextWindowTokens) > 100_000_000))
    || (d.reason !== undefined && (typeof d.reason !== "string" || !d.reason || d.reason.length > 240))
    || (d.configuration === "invalid" && !d.reason)
    || Object.keys(d).some(key => !["tools", "contextWindowTokens", "configuration", "reason"].includes(key))) throw new Error("模型能力信息无效。");
  return { tools: d.tools as ModelCapabilities["tools"], configuration: d.configuration as ModelCapabilities["configuration"],
    ...(d.contextWindowTokens !== undefined ? { contextWindowTokens: Number(d.contextWindowTokens) } : {}), ...(d.reason ? { reason: String(d.reason) } : {}) };
}

/** 搭建助手必须能执行受控工具；容量过小在发送请求之前明确阻断。 */
export function builderModelBlockedReason(capabilities?: ModelCapabilities) {
  if (capabilities?.configuration === "invalid") return capabilities.reason;
  if (capabilities?.tools === "unsupported") return "该模型声明不支持工具调用，无法用于配置助手。";
  if (capabilities?.contextWindowTokens !== undefined && capabilities.contextWindowTokens < 8192) return "该模型声明的上下文少于 8192 tokens，无法满足配置助手的最低预算。";
}
