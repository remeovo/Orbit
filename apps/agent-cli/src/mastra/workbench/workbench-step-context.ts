import type { ProcessInputStepArgs } from "@mastra/core/processors";
import { builderTokens } from "../context/history-context.js";
import { BUILDER_DELEGATION_TOOL } from "./workbench-builder-delegation.js";

type StepMessages = ProcessInputStepArgs["messages"];
const referenceFields = new Set(["id", "name", "status", "revision", "version", "versionId", "taskId", "taskStatus", "designSessionId", "agentId", "agentRevision", "workflowId", "workflowDraftId", "runId", "skillId", "reference", "total"]);

function references(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const entries = Object.entries(value).filter(([key, item]) => referenceFields.has(key)
    && (typeof item === "string" && item.length <= 240 || typeof item === "number"));
  return Object.fromEntries(entries);
}

function compactReceipt(value: Record<string, unknown>) {
  const detail = value.result && typeof value.result === "object" && !Array.isArray(value.result)
    ? Object.entries(value.result) : [];
  const fields = Object.fromEntries(detail.flatMap(([key, item]) => {
    const preview = references(item);
    return Object.keys(preview).length ? [[key, preview]] : [];
  }));
  return { ...references(value), operationId: value.operationId, resources: value.resources,
    result: { ...references(value.result), ...fields }, contextCompacted: true,
    note: "此处只保留操作回执，详情见工作台原记录。请根据可见字段回答，不能推断未展示的详情。" };
}

function compactToolResult(tool: string, result: unknown) {
  // 分段读取的正文是本轮回答的依据，不能缩成只含操作 ID 的回执。
  if (tool === "read_message_file") return;
  if (!result || typeof result !== "object" || Array.isArray(result)) return;
  const value = result as Record<string, unknown>;
  if (value.contextCompacted) return;
  // 原生委派由 Mastra 在工具响应的 text 内返回配置助手回执。
  if (tool === BUILDER_DELEGATION_TOOL && typeof value.text === "string") {
    let details: Record<string, unknown>;
    try { details = JSON.parse(value.text); }
    catch { return; }
    if (!details || typeof details !== "object") return;
    if (!details.contextCompacted && typeof details.taskId === "string") {
      return { ...value, text: JSON.stringify({ ...references(details), planSummary: references(details.planSummary), contextCompacted: true }) };
    }
    return;
  }
  if (value.status === "succeeded" && typeof value.operationId === "string") return compactReceipt(value);
}

/** 在模型请求超过本步可用窗口时收拢成功回执，保留调用配对和 BFF 存档。 */
export function fitWorkbenchStep(messages: StepMessages, available: number, estimate: (messages: StepMessages) => number) {
  let cost = estimate(messages);
  if (cost <= available) return { messages, cost };
  const compacted = [...messages];
  for (const [index, message] of messages.entries()) {
    if (message.role !== "assistant") continue;
    const parts = message.content.parts.map(part => {
      if (part.type !== "tool-invocation" || part.toolInvocation.state !== "result") return part;
      const { result, toolName } = part.toolInvocation;
      if (result === undefined) return part;
      const originalCost = builderTokens(result);
      if (originalCost <= 640) return part;
      const compact = compactToolResult(toolName, result);
      if (!compact || builderTokens(compact) >= originalCost) return part;
      return { ...part, toolInvocation: { ...part.toolInvocation, result: compact } };
    });
    if (parts.every((part, partIndex) => part === message.content.parts[partIndex])) continue;
    compacted[index] = { ...message, content: { ...message.content, parts } };
    cost = estimate(compacted);
    if (cost <= available) break;
  }
  return { messages: compacted, cost };
}
