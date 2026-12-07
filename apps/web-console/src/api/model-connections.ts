import type { ModelConnectionLifecycleInput, ModelConnectionCatalog, ModelConnectionInput, ModelConnectionUpdate, ModelConnectionSummary, ModelProviderSummary } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "./client";

export type { ModelConnectionCatalog, ModelConnectionInput, ModelConnectionUpdate, ModelConnectionSummary, ModelProviderSummary };

/** 用户主动触发的小额文本请求；保存配置不会隐式执行此测试。 */
export function testModelConnection(connection: ModelConnectionSummary) {
  return requestJson<{ ok: boolean; durationMs: number; modelId: string }>(`/api/model-connections/${encodeURIComponent(connection.id)}/test`, jsonRequest("POST", { reference: connection.reference }));
}

/** 接入目录由 Agent 端框架提供，Web 不维护供应商或协议映射。 */
export async function fetchModelProviders() {
  const result = await requestJson<{ providers: ModelProviderSummary[] }>("/api/model-connections/providers");
  if (!Array.isArray(result.providers) || !result.providers.length) throw new Error("供应商目录为空，请检查 Agent 服务版本。");
  return result.providers;
}

/** 读取无凭据的模型目录，供设置和 Agent 选择器共用。 */
export async function fetchModelConnections() {
  const catalog = await requestJson<ModelConnectionCatalog>("/api/model-connections");
  if (!catalog || !Array.isArray(catalog.connections) || !Array.isArray(catalog.configuredModels)
    || typeof catalog.defaultModel !== "string" || catalog.configuredModels.some(model => typeof model !== "string")
    || (catalog.deletedConnections !== undefined && !Array.isArray(catalog.deletedConnections))) throw new Error("模型目录格式无效，请刷新或检查服务版本。");
  if ([...catalog.connections, ...(catalog.deletedConnections ?? [])].some(connection => !connection
    || typeof connection.id !== "string" || typeof connection.name !== "string" || typeof connection.reference !== "string"
    || (connection.previousReferences !== undefined && (!Array.isArray(connection.previousReferences) || connection.previousReferences.some(reference => typeof reference !== "string"))))) throw new Error("模型目录配置格式无效，请刷新或检查服务版本。");
  return catalog;
}

/** 密钥仅在提交时传给本机服务端，返回摘要不含密钥。 */
export async function createModelConnection(input: ModelConnectionInput) {
  const result = await requestJson<{ connection: ModelConnectionSummary }>("/api/model-connections", jsonRequest("POST", input));
  return result.connection;
}

/** 保存模型修订；旧引用继续服务已发布版本。 */
export async function updateModelConnection(id: string, input: ModelConnectionUpdate) {
  const result = await requestJson<{ connection: ModelConnectionSummary }>(`/api/model-connections/${encodeURIComponent(id)}`, jsonRequest("PATCH", input));
  return result.connection;
}

/** 删除只隐藏可选配置，保留已有绑定。 */
export async function deleteModelConnection(id: string, input: ModelConnectionLifecycleInput) {
  await requestJson(`/api/model-connections/${encodeURIComponent(id)}`, jsonRequest("DELETE", input));
}

/** 恢复已删除配置的可选状态。 */
export async function restoreModelConnection(id: string, input: ModelConnectionLifecycleInput) {
  await requestJson(`/api/model-connections/${encodeURIComponent(id)}/restore`, jsonRequest("POST", input));
}
