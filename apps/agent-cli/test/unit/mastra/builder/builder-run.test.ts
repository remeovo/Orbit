import { expect, it, vi } from "vitest";
import { BuilderRun } from "../../../../src/mastra/builder/builder-run.js";
import { BUILDER_RUN_LIMITS } from "@orbit/runtime-contracts";
it("主模型和摘要单独计次并累计已知用量，不重复或补造未知 tokens", () => {
  const emit = vi.fn(); const run = new BuilderRun(emit, new AbortController().signal, 16000);
  run.begin("summary", 100, 2048); run.complete("summary", { inputTokens: 15, outputTokens: 8 });
  run.begin("generation", 200, 4096); run.complete("generation", { inputTokens: undefined, outputTokens: undefined });
  run.begin("generation", 220, 4096); run.complete("generation", { inputTokens: 30, outputTokens: 9 });
  expect(run.snapshot()).toMatchObject({ summary: { calls: 1, completedCalls: 1, knownUsageCalls: 1, inputTokens: 15, outputTokens: 8 }, generation: { calls: 2, completedCalls: 2, knownUsageCalls: 1, inputTokens: 30, outputTokens: 9 }, reservedTokens: 10760 });
  expect(() => run.complete("generation", { inputTokens: 30, outputTokens: 9 })).toThrow();
});
it("总调用与累计估算预算在下一次请求之前阻断，不计入被拒绝的调用", () => {
  const run = new BuilderRun(() => {}, new AbortController().signal, 16000);
  for (let i = 0; i < BUILDER_RUN_LIMITS.maxSummaryCalls; i++) { run.begin("summary", 100, 2048); run.complete("summary", {}); }
  expect(() => run.begin("summary", 100, 2048)).toThrow(); expect(run.snapshot().summary.calls).toBe(BUILDER_RUN_LIMITS.maxSummaryCalls);
  const costly = new BuilderRun(() => {}, new AbortController().signal, 128000);
  costly.begin("generation", 127000, 1000); costly.complete("generation", {});
  costly.begin("generation", 127000, 1000); costly.complete("generation", {});
  expect(() => costly.begin("generation", 127000, 1000)).toThrow(); expect(costly.snapshot().generation.calls).toBe(2);
});
it("停止不发新事件或开始新调用，未完成的已开始请求保留未知用量", () => {
  const controller = new AbortController(); const emit = vi.fn(); const run = new BuilderRun(emit, controller.signal, 16000);
  run.begin("generation", 100, 4096); controller.abort();
  expect(() => run.begin("generation", 100, 4096)).toThrow(); expect(run.snapshot().generation).toEqual({ calls: 1, completedCalls: 0, knownUsageCalls: 0 });
});
