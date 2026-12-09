import type { AgentBuilderEvent } from "./agent-builder.js";

/** 单次 BFF HTTP 事件流内的顺序；重放/新连接重新从 1 开始，不代表持久化事件游标。 */
export type BuilderEventTrace = { turnId: string; sequence: number; at: number };

/** 解析不含正文的事件关联信息。 */
export function parseBuilderEventTrace(value: unknown): BuilderEventTrace {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("搭建事件追踪无效。");
  const d = value as Record<string, unknown>;
  if (typeof d.turnId !== "string" || !/^[\w-]{1,80}$/.test(d.turnId) || !Number.isSafeInteger(d.sequence) || Number(d.sequence) < 1 || !Number.isSafeInteger(d.at) || Number(d.at) < 0) throw new Error("搭建事件追踪无效。");
  return { turnId: d.turnId, sequence: Number(d.sequence), at: Number(d.at) };
}

/** BFF 在输出边界统一编号，Runtime 工具身份另由 operation.call 保留。 */
export function createBuilderEventEmitter(turnId: string, emit: (event: AgentBuilderEvent) => void) {
  parseBuilderEventTrace({ turnId, sequence: 1, at: 0 });
  let sequence = 0;
  return (event: AgentBuilderEvent) => emit({ ...event, trace: { turnId, sequence: ++sequence, at: Date.now() } });
}
