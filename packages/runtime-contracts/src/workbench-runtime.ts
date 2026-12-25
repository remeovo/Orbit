import type { WorkbenchFile } from "./workbench-files.js";
import type { WorkbenchToolId } from "./workbench-tools.js";
import type { WorkbenchAttachment } from "./workbench-attachments.js";
import { parseBuilderMemory, parseBuilderContextSnapshot, type BuilderDesignMemory, type BuilderContextSnapshot } from "./agent-builder-memory.js";
import type { BuilderRunProgress } from "./agent-builder-run.js";
import { parseBuilderRunProgress } from "./agent-builder-run.js";
import type { WorkbenchResource, WorkbenchTask, WorkbenchOperation } from "./workbench.js";

/** 主助手与 BFF 共用回合时限，为委派及查询后试跑等多次模型调用预留时间。 */
export const WORKBENCH_RUN_LIMITS = Object.freeze({ timeoutMs: 120_000, maxSteps: 8, maxModelCalls: 16, maxToolCalls: 12, maxOutputTokens: 2048, maxOutputChars: 20000, maxContextTokens: 16000, maxReservedTokens: 128000 });
/** 主助手内部无法继续整理上下文的诊断，产品层使用已保存的操作回执给出后续入口。 */
export function isWorkbenchContextError(code?: string) {
  return code === "WORKBENCH_CONTEXT_LIMIT" || code === "WORKBENCH_CONTEXT_FAILED" || code === "WORKBENCH_CONTEXT_INVALID";
}
/** 受信 BFF 构建的有限上下文；grant 只由工具客户端读取，不能进入模型消息或日志。 */
export type WorkbenchRuntimeInput = {
  sessionId: string; turnId: string; modelId: string; grant: string;
  /** BFF 已注册并准许用于本轮的工具。 */
  toolIds: readonly WorkbenchToolId[];
  attachments?: WorkbenchAttachment[];
  files?: WorkbenchFile[];
  recentFiles?: WorkbenchFile[];
  sessionRevision: number; memory?: BuilderDesignMemory; currentTaskId?: string;
  message: string; history: Array<{ ordinal: number; message: string; reply: string }>;
  tasks: WorkbenchTask[]; resources: WorkbenchResource[];
  operations: Array<Pick<WorkbenchOperation, "id" | "tool" | "status" | "reservedId" | "resources" | "error">>;
};
/** Runtime 输出只提供执行事实；产品操作由 BFF 自己记录，不接收模型编造的写入结果。 */
export type WorkbenchRuntimeEvent =
  | { type: "text"; delta: string }
  | { type: "progress"; progress: BuilderRunProgress }
  | { type: "result"; text: string; progress: BuilderRunProgress; memory?: BuilderDesignMemory; contextSnapshot?: BuilderContextSnapshot }
  | { type: "error"; code: string; message: string };

function parseProgress(value: unknown) {
  const progress = parseBuilderRunProgress(value);
  if (progress.generation.calls > WORKBENCH_RUN_LIMITS.maxSteps || progress.summary.calls > 8 || progress.generation.calls + progress.summary.calls > WORKBENCH_RUN_LIMITS.maxModelCalls || progress.reservedTokens > WORKBENCH_RUN_LIMITS.maxReservedTokens || progress.contextWindowTokens > WORKBENCH_RUN_LIMITS.maxContextTokens) throw new Error("主助手统计超过部署预算。");
  return progress;
}

/** 有界 NDJSON 解码；中断或畸形流明确失败，不把半轮文本当作成功。 */
export async function* readWorkbenchRuntimeEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<WorkbenchRuntimeEvent> {
  const reader = body.getReader(), decoder = new TextDecoder();
  let pending = "", total = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  function parse(line: string): WorkbenchRuntimeEvent {
    const item = JSON.parse(line);
    if (item.type === "text" && typeof item.delta === "string" && item.delta.length <= WORKBENCH_RUN_LIMITS.maxOutputChars) return { type: "text", delta: item.delta };
    if (item.type === "progress") return { type: "progress", progress: parseProgress(item.progress) };
    if (item.type === "result" && typeof item.text === "string" && item.text.trim() && item.text.length <= WORKBENCH_RUN_LIMITS.maxOutputChars) return { type: "result", text: item.text, progress: parseProgress(item.progress), ...(item.memory === undefined ? {} : { memory: parseBuilderMemory(item.memory) }), ...(item.contextSnapshot === undefined ? {} : { contextSnapshot: parseBuilderContextSnapshot(item.contextSnapshot) }) };
    if (item.type === "error" && typeof item.code === "string" && /^WORKBENCH_[A-Z_]+$/.test(item.code) && typeof item.message === "string" && item.message.length <= 400) return item;
    throw new Error("主助手运行事件无效。");
  }
  try {
    signal.throwIfAborted();
    while (true) {
      const { value, done } = await reader.read(); signal.throwIfAborted();
      pending += decoder.decode(value, { stream: !done }); total += value?.byteLength ?? 0;
      if (total > 4_000_000 || pending.length > 256000) throw new Error("主助手事件流超过传输限制。");
      let end;
      while ((end = pending.indexOf("\n")) >= 0) { const line = pending.slice(0, end); pending = pending.slice(end + 1); if (line.trim()) yield parse(line); }
      if (done) { if (pending.trim()) yield parse(pending); break; }
    }
  } finally { signal.removeEventListener("abort", abort); await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
