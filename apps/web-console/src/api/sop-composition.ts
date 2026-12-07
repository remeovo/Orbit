import type { SopComposeAgent, SopComposeInput, SopComposeResult } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "./client";
export type { SopComposeAgent, SopComposeResult };

/** 只读取可用于规划的固定版本摘要，不读取凭据。 */
export async function fetchSopComposeCatalog() {
  const response = await requestJson<{ data: SopComposeAgent[] }>("/api/sops/compose/catalog");
  return response.data;
}

/** 创建新的 SOP 候选草稿；模型执行和校验均由服务端完成。 */
export async function composeSopDraft(input: SopComposeInput, signal?: AbortSignal) {
  const response = await requestJson<{ data: SopComposeResult }>("/api/sops/compose", { ...jsonRequest("POST", input), signal });
  return response.data;
}
