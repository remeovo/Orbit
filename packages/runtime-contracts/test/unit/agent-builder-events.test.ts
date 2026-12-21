import { expect, it } from "vitest";
import { createBuilderEventEmitter, parseAgentBuilderOperation, readAgentBuilderEvents } from "../../src/agent-builder.js";
import type { AgentBuilderEvent } from "../../src/agent-builder.js";
const call = { callId: "call-1", turnId: "turn-1", index: 1, startedAt: 10, finishedAt: 15, durationMs: 5, effect: "candidate" };
const operation = { tool: "update_agent_plan", status: "succeeded", detail: "已修改候选", fields: ["name"], call };
it("工具调用保留身份、耗时和副作用类型，旧操作记录仍可读", () => {
  expect(parseAgentBuilderOperation(operation)).toEqual(operation);
  const { call: _call, ...legacy } = operation; expect(parseAgentBuilderOperation(legacy)).toEqual(legacy);
  for (const invalid of [
    { ...call, durationMs: -1 }, { ...call, durationMs: 2 }, { ...call, index: 0 },
    { ...call, effect: "publish" }, { ...call, callId: "" },
  ]) expect(() => parseAgentBuilderOperation({ ...operation, call: invalid })).toThrow();
  expect(() => parseAgentBuilderOperation({ ...operation, error: { code: "BUILDER_TOOL_INVALID", message: "失败" } })).toThrow();
});
async function read(events: unknown[]) {
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode(events.map(event => JSON.stringify(event)).join("\n") + "\n")); controller.close(); } });
  const result = []; for await (const event of readAgentBuilderEvents(stream)) result.push(event); return result;
}
it("事件从 1 连续编号且属于同一回合，序号缺口和跨回合拼接必须拒绝", async () => {
  const events: AgentBuilderEvent[] = [];
  const emit = createBuilderEventEmitter("turn-1", event => events.push(event));
  emit({ type: "operation", operation }); emit({ type: "text", delta: "说明" }); emit({ type: "error", code: "BUILDER_SAVE_FAILED", message: "未保存" });
  expect(events.map(event => event.trace?.sequence)).toEqual([1, 2, 3]);
  expect((await read(events))).toEqual(events);
  await expect(read([events[0], { ...events[1], trace: { ...events[1]!.trace, sequence: 3 } }])).rejects.toThrow();
  await expect(read([events[0], { ...events[1], trace: { ...events[1]!.trace, turnId: "other" } }])).rejects.toThrow();
  await expect(read([events[0], { type: "text", delta: "untraced" }])).rejects.toThrow();
  await expect(read([{ ...events[0], operation: { ...operation, call: { ...call, turnId: "foreign" } } }])).rejects.toThrow();
});
