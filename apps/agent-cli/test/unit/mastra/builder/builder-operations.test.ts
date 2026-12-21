import { expect, it, vi } from "vitest";
import { BuilderOperations } from "../../../../src/mastra/builder/builder-operations.js";
it("实际调用身份、开始时间和耗时随操作保存，摘要和事件均脱敏", () => {
  vi.useFakeTimers(); vi.setSystemTime(100);
  try {
    const emit = vi.fn(); const journal = new BuilderOperations("turn", emit, new AbortController().signal, ["credential-secret"]);
    const id = journal.begin("sdk-call"); vi.advanceTimersByTime(15);
    journal.finish(id, { tool: "read_agent_plan", status: "succeeded", detail: "credential-secret", fields: [] });
    expect(journal.operations[0]).toMatchObject({ detail: "[REDACTED]", call: { callId: "sdk-call", turnId: "turn", startedAt: 100, finishedAt: 115, durationMs: 15, index: 1, effect: "read" } });
    expect(JSON.stringify(emit.mock.calls)).not.toContain("credential-secret");
  } finally { vi.useRealTimers(); }
});
it("框架参数校验拒绝可追溯但不记录参数，重复结果只记一次", () => {
  const journal = new BuilderOperations("turn", () => {}, new AbortController().signal);
  const payload = { toolCallId: "invalid", toolName: "update_agent_plan", result: { error: true, message: "apiKey=user-secret" } };
  journal.observe("tool-call", payload); journal.observe("tool-result", payload); journal.observe("tool-result", payload);
  expect(journal.operations).toHaveLength(1);
  expect(journal.operations[0]).toMatchObject({ status: "failed", error: { code: "BUILDER_TOOL_REJECTED" }, call: { callId: "invalid", index: 1 } });
  expect(JSON.stringify(journal.operations)).not.toContain("user-secret");
});
it("调用次数、身份唯一性、未授权工具与取消不能依靠模型自觉", () => {
  const journal = new BuilderOperations("turn", () => {}, new AbortController().signal);
  for (let i = 0; i < 12; i++) journal.begin(`call-${i}`);
  expect(() => journal.begin("call-13")).toThrow();
  const duplicate = new BuilderOperations("turn", () => {}, new AbortController().signal);
  duplicate.begin("same"); expect(() => duplicate.begin("same")).toThrow();
  duplicate.observe("tool-error", { toolCallId: "other", toolName: "bash" }); expect(duplicate.failure).toContain("未授权");
  const controller = new AbortController(); controller.abort();
  expect(() => new BuilderOperations("turn", () => {}, controller.signal).begin("x")).toThrow();
});
