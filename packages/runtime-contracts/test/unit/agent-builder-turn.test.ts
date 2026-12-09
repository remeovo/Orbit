import { expect, it } from "vitest";
import { parseAgentBuilderTurn } from "../../src/agent-builder-turn.js";
import { readAgentBuilderEvents } from "../../src/agent-builder.js";
const turn = { id: "one", sessionId: "s", modelId: "qa", requestFingerprint: "a".repeat(64), baseRevision: 0, status: "running", startedAt: 10 };
it("回合契约验证状态与提交修订，不能把未完成结果当作保存成功", () => {
  expect(parseAgentBuilderTurn(turn)).toEqual(turn);
  expect(parseAgentBuilderTurn({ ...turn, status: "succeeded", finishedAt: 12, committedRevision: 1 }).status).toBe("succeeded");
  expect(parseAgentBuilderTurn({ ...turn, status: "interrupted", finishedAt: 12, error: { code: "BUILDER_INTERRUPTED", message: "已中断" } }).status).toBe("interrupted");
  for (const invalid of [
    { ...turn, status: "unknown" }, { ...turn, finishedAt: 12 },
    { ...turn, status: "failed", finishedAt: 12 },
    { ...turn, status: "succeeded", finishedAt: 12 },
    { ...turn, status: "succeeded", finishedAt: 9, committedRevision: 1 },
    { ...turn, status: "succeeded", finishedAt: 12, committedRevision: 2 },
    { ...turn, error: { code: "BUILDER_FAILED", message: "error" } },
  ]) expect(() => parseAgentBuilderTurn(invalid)).toThrow();
});
it("NDJSON 保留回合状态与安全错误码，并拒绝畸形元数据", async () => {
  async function read(event: unknown) {
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n")); controller.close(); } });
    const events = []; for await (const item of readAgentBuilderEvents(stream)) events.push(item); return events;
  }
  expect(await read({ type: "turn", turn })).toEqual([{ type: "turn", turn }]);
  const progress = { generation: { calls: 1, completedCalls: 0, knownUsageCalls: 0 }, summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 4200, contextWindowTokens: 16000 };
  expect(await read({ type: "progress", progress })).toEqual([{ type: "progress", progress }]);
  const failed = { ...turn, progress, status: "failed", finishedAt: 12, endReason: "timeout", error: { code: "BUILDER_TIMEOUT", message: "超时" } };
  expect(parseAgentBuilderTurn(failed)).toEqual(failed);
  expect(() => parseAgentBuilderTurn({ ...failed, endReason: "completed" })).toThrow();
  await expect(read({ type: "progress", progress: { ...progress, apiKey: "secret" } })).rejects.toThrow();
  expect(await read({ type: "error", code: "BUILDER_TIMEOUT", message: "超时" })).toHaveLength(1);
  await expect(read({ type: "turn", turn: { ...turn, status: "success" } })).rejects.toThrow();
  await expect(read({ type: "error", code: "secret credentials", message: "失败" })).rejects.toThrow();
});
