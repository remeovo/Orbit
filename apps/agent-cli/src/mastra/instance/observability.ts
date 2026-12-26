import { LangfuseExporter } from "@mastra/langfuse";
import { NoOpObservability, SamplingStrategyType, SpanType } from "@mastra/core/observability";
import { Observability } from "@mastra/observability";
import { currentServiceTenant } from "@orbit/service-auth";
import { getPrivacyConfig } from "../../config/runtime-config.js";

const diagnosticAttributes = new Set([
  "model", "provider", "responseModel", "usage", "completionStartTime",
  "finishReason", "streaming", "stepIndex", "status", "success", "toolType",
]);
const diagnosticMetadata = new Set(["orbitRunId", "orbitAgentVersion", "orbitRecoveryId", "resumedFromSpanId"]);

/** 接入本地 Langfuse，只导出定位运行所需的诊断字段。 */
export function createMastraObservability(persistenceEnabled: boolean, env = process.env) {
  const privacy = getPrivacyConfig(env);
  if (!persistenceEnabled || env.NODE_ENV === "production" || env.AGENT_MODE === "saas"
    || privacy.observabilityMode !== "default") {
    return new NoOpObservability();
  }
  const baseUrl = env.LANGFUSE_BASE_URL?.trim();
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = env.LANGFUSE_SECRET_KEY?.trim();
  if (!baseUrl && !publicKey && !secretKey) return new NoOpObservability();
  if (!baseUrl || !publicKey || !secretKey) {
    throw new Error("本地 Langfuse 需要同时配置 LANGFUSE_BASE_URL、LANGFUSE_PUBLIC_KEY 和 LANGFUSE_SECRET_KEY。");
  }
  const endpoint = new URL(baseUrl);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)
    || !["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw new Error("Langfuse 观测地址必须是本机 HTTP(S) 地址。");
  }
  return new Observability({ configs: { default: {
    serviceName: "orbit-agent-runtime",
    sampling: { type: SamplingStrategyType.CUSTOM, sampler: () => !currentServiceTenant() },
    excludeSpanTypes: [SpanType.MODEL_CHUNK],
    exporters: [new LangfuseExporter({
      baseUrl, publicKey, secretKey, environment: "orbit-local",
      customSpanFormatter: (span) => ({
        ...span,
        input: undefined,
        output: undefined,
        requestContext: undefined,
        attributes: Object.fromEntries(Object.entries(span.attributes ?? {}).filter(([key]) => diagnosticAttributes.has(key))),
        metadata: Object.fromEntries(Object.entries(span.metadata ?? {}).filter(([key]) => diagnosticMetadata.has(key))),
        errorInfo: span.errorInfo ? { message: "Execution failed" } : undefined,
      }),
    })],
  } } });
}
