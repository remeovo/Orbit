import { expect, it } from "vitest";
import { validateBuilderProgress } from "../../../src/agent-builder/builder-run-state.js";
const phase = { calls: 1, completedCalls: 0, knownUsageCalls: 0 };
const first = { generation: phase, summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 100, contextWindowTokens: 16000 };
it("跨端统计递增，只有部分用量时保留未知请求，不允许回退或换窗口", () => {
  const final = { ...first, generation: { calls: 1, completedCalls: 1, knownUsageCalls: 1, inputTokens: 10, outputTokens: 5 } };
  expect(validateBuilderProgress(final, first)).toEqual(final);
  for (const bad of [first, { ...final, contextWindowTokens: 8192 }, { ...final, reservedTokens: 90 }, { ...final, generation: { ...final.generation, inputTokens: 9 } }]) expect(() => validateBuilderProgress(bad, final)).toThrow();
});
