import { modelSupportsAttachments } from "@mastra/core/llm";
import { WORKBENCH_FILE_LIMITS, type WorkbenchRuntimeInput } from "@orbit/runtime-contracts";
import { resolveAgentServiceToken } from "@orbit/service-auth";
import { workbenchProductEndpoint } from "./workbench-tools.js";
import { WorkbenchRuntimeError } from "./workbench-runtime-error.js";

/** 图片从固定 BFF 出口读取，授权绑定到当前正在运行的回合。 */
export async function loadWorkbenchImages(input: WorkbenchRuntimeInput, model: { providerId: string; modelId: string; supportsImages?: boolean }, signal: AbortSignal, env?: NodeJS.ProcessEnv, fetchImpl = fetch) {
  const files = (input.files ?? []).filter(file => file.kind === "image");
  const canReadImages = model.supportsImages ?? (modelSupportsAttachments(`${model.providerId}/${model.modelId}`) === true);
  if (!files.length || !canReadImages) return [];
  const token = resolveAgentServiceToken({}, env);
  const base = workbenchProductEndpoint(env);
  const images: Array<{ data: Uint8Array; mediaType: string }> = [];
  for (const file of files) {
    const response = await fetchImpl(new URL(`images/${encodeURIComponent(file.id)}`, base), {
      signal, redirect: "error", headers: { "X-Orbit-Workbench-Grant": input.grant, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    const size = Number(response.headers.get("content-length"));
    if (!response.ok || size !== file.bytes || size > WORKBENCH_FILE_LIMITS.maxBytes || response.headers.get("content-type") !== file.mediaType) {
      throw new WorkbenchRuntimeError("WORKBENCH_ATTACHMENT_INVALID", "无法读取本轮图片，请重新发送附件。");
    }
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.byteLength !== file.bytes) throw new WorkbenchRuntimeError("WORKBENCH_ATTACHMENT_INVALID", "图片未完整返回，请重新发送附件。");
    images.push({ data, mediaType: file.mediaType });
  }
  return images;
}
