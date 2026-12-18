import { describe, expect, it, vi } from "vitest";
import { getBashSandboxMode, RUNTIME_CONFIG } from "../../../src/config/runtime-config.js";

describe("runtime-config", () => {
  it("should expose positive numeric defaults", () => {
    expect(RUNTIME_CONFIG.bashTimeoutMs).toBeGreaterThan(0);
    expect(RUNTIME_CONFIG.bashMaxOutputChars).toBeGreaterThan(0);
    expect(RUNTIME_CONFIG.bashSandboxMode).toBe("workspace-write");
    expect(RUNTIME_CONFIG.compactThresholdTokens).toBeGreaterThan(0);
    expect(RUNTIME_CONFIG.compactMinReductionTokens).toBeGreaterThanOrEqual(0);
    expect(RUNTIME_CONFIG.modelContextWindowTokens).toBeGreaterThan(0);
    expect(RUNTIME_CONFIG.modelContextReserveTokens).toBeGreaterThanOrEqual(0);
    expect(RUNTIME_CONFIG.modelMaxCompletionTokens).toBeGreaterThan(0);
    expect(RUNTIME_CONFIG.schedulerPollIntervalMs).toBeGreaterThan(0);
    expect(RUNTIME_CONFIG.autonomyIdleTimeoutMs).toBeGreaterThan(0);
    expect(RUNTIME_CONFIG.subagentDefaultWaitTimeoutMs).toBeGreaterThan(0);
    expect(RUNTIME_CONFIG.mcpStartupTimeoutMs).toBeGreaterThan(0);
    expect(RUNTIME_CONFIG.mcpRequestTimeoutMs).toBeGreaterThan(0);
    expect(RUNTIME_CONFIG.mcpToolRetryMaxAttempts).toBeGreaterThanOrEqual(0);
    expect(RUNTIME_CONFIG.deliveryStageTimeoutMs).toBeGreaterThan(0);
    expect(RUNTIME_CONFIG.deliveryRetryMaxAttempts).toBeGreaterThanOrEqual(0);
  });

  it("defaults to usage tracking locally and retains the shared deployment budgets", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("AGENT_MODEL_SESSION_TOKEN_BUDGET", undefined);
    vi.stubEnv("AGENT_MODEL_DAILY_TOKEN_BUDGET", undefined);
    try {
      vi.stubEnv("AGENT_MODE", "local");
      vi.resetModules();
      const local = (await import("../../../src/config/runtime-config.js")).RUNTIME_CONFIG;
      expect(local).toMatchObject({ modelSessionTokenBudget: 0, modelDailyTokenBudget: 0 });
      vi.stubEnv("AGENT_MODE", "saas");
      vi.resetModules();
      const shared = (await import("../../../src/config/runtime-config.js")).RUNTIME_CONFIG;
      expect(shared).toMatchObject({ modelSessionTokenBudget: 200_000, modelDailyTokenBudget: 2_000_000 });
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("normalizes bash sandbox mode values", () => {
    expect(getBashSandboxMode({})).toBe("workspace-write");
    expect(getBashSandboxMode({ AGENT_BASH_SANDBOX_MODE: "off" })).toBe("off");
    expect(getBashSandboxMode({ AGENT_BASH_SANDBOX_MODE: "strict-readonly" })).toBe("strict-readonly");
    expect(getBashSandboxMode({ AGENT_BASH_SANDBOX_MODE: "invalid" })).toBe("workspace-write");
  });
});
