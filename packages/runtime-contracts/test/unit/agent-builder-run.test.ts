import { expect, it } from "vitest";
import { BUILDER_RUN_LIMITS, parseBuilderRunProgress, builderEndReason } from "../../src/index.js";
const phase = { calls: 1, completedCalls: 1, knownUsageCalls: 1, inputTokens: 20, outputTokens: 4 };
it("预算元数据统一，未知用量必须保留，不将缺失写成零", () => {
  expect(BUILDER_RUN_LIMITS).toMatchObject({ timeoutMs: 60000, maxSteps: 8, maxToolCalls: 12 });
  const progress = { generation: phase, summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 100, contextWindowTokens: 16000 };
  expect(parseBuilderRunProgress(progress)).toEqual(progress);
  for (const invalid of [{ ...progress, reservedTokens: -1 }, { ...progress, generation: { ...phase, knownUsageCalls: 2 } }, { ...progress, summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0, inputTokens: 0, outputTokens: 0 } }, { ...progress, generation: { ...phase, outputTokens: null } }, { ...progress, apiKey: "secret" }]) expect(() => parseBuilderRunProgress(invalid)).toThrow();
});
it("稳定结束原因区分用户取消、超时、资源限制和真实模型失败", () => {
  expect(builderEndReason("succeeded")).toBe("completed"); expect(builderEndReason("cancelled")).toBe("cancelled"); expect(builderEndReason("interrupted")).toBe("interrupted");
  expect(builderEndReason("failed", "BUILDER_TIMEOUT")).toBe("timeout"); expect(builderEndReason("failed", "BUILDER_STEP_LIMIT")).toBe("step_limit");
  expect(builderEndReason("failed", "BUILDER_TOOL_LIMIT")).toBe("tool_limit"); expect(builderEndReason("failed", "BUILDER_RESOURCE_LIMIT")).toBe("resource_limit");
  expect(builderEndReason("failed", "BUILDER_PROFILE_CHANGED")).toBe("configuration"); expect(builderEndReason("failed", "BUILDER_SAVE_FAILED")).toBe("save_failed");
});
