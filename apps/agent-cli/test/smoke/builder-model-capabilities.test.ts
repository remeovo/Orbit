import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Mastra } from "@mastra/core/mastra";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { expect, it } from "vitest";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { ModelConnectionStore } from "../../src/services/model-connection-store.js";
import { MastraAgentBuilderAdapter } from "../../src/mastra/builder/agent-builder-adapter.js";
import { startModelProvider } from "../fixtures/model-provider.js";
import type { AgentBuilderTurnInput } from "@orbit/runtime-contracts";
for (const protocol of ["openai-compatible", "openai", "anthropic", "google", "deepseek"]) {
  it(`${protocol}：工具禁用/容量过小阻止所有模型调用，实际预算不超过模型声明`, async () => {
    const root = mkdtempSync(join(tmpdir(), "orbit-builder-model-"));
    const provider = await startModelProvider({ tool: { name: "update_agent_plan", input: { preferences: "简洁" } }, text: () => "已更新" });
    const mastra = new Mastra({ logger: new ConsoleLogger({ name: "capability", level: LogLevel.ERROR }) });
    const catalog = new ModelCatalog({ connections: new ModelConnectionStore(root), env: { TEST_KEY: "fixture-key" }, config: {
      providers: { fixture: { provider: protocol, baseUrl: provider.baseUrl, apiKeyEnv: "TEST_KEY" } },
      models: { disabled: { provider: "fixture", modelId: "test-model", supportsTools: false, contextWindowTokens: 64000 }, tiny: { provider: "fixture", modelId: "test-model", supportsTools: true, contextWindowTokens: 4096 }, small: { provider: "fixture", modelId: "test-model", supportsTools: true, contextWindowTokens: 8192 }, large: { provider: "fixture", modelId: "test-model", contextWindowTokens: 64000 } },
    } });
    const adapter = new MastraAgentBuilderAdapter({ mastra, catalog, policy: { selectModel: async (_role, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: async () => null, finalizeUsage: async () => {} } });
    const input: AgentBuilderTurnInput = { sessionId: randomUUID(), turnId: randomUUID(), modelId: "small", message: "改成简洁风格", history: [], plan: { name: "翻译", description: "", systemPrompt: "翻译英文", preferences: "", modelId: "small", skillIds: [] }, catalog: { models: [{ reference: "small", name: "QA" }], skills: [] } };
    try {
      const history = Array.from({ length: 16 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? "assistant" as const : "user" as const, content: "长历史".repeat(500), at: i }));
      for (const modelId of ["disabled", "tiny"]) {
        await expect(adapter.turn({ ...input, history, modelId }, () => {}, new AbortController().signal)).rejects.toMatchObject({ code: "BUILDER_MODEL_UNAVAILABLE" });
        expect(provider.requests).toHaveLength(0); expect(Object.keys(mastra.listAgents())).toHaveLength(0);
      }
      const connection = catalog.createConnection({ name: "connection-disabled", provider: "openai-compatible", modelId: "test-model", baseUrl: provider.baseUrl, supportsTools: false });
      await expect(adapter.turn({ ...input, modelId: connection.reference }, () => {}, new AbortController().signal)).rejects.toMatchObject({ code: "BUILDER_MODEL_UNAVAILABLE" });
      expect(provider.requests).toHaveLength(0);
      const small = await adapter.turn(input, () => {}, new AbortController().signal);
      expect(small.contextSnapshot).toMatchObject({ contextWindowTokens: 8192, inputBudgetTokens: 4096, outputReserveTokens: 2048 });
      expect(small.contextSnapshot!.estimatedInputTokens).toBeLessThanOrEqual(4096); expect(provider.requests).toHaveLength(2);
      const requestBody = provider.requests[0]!.body;
      expect(requestBody.max_tokens ?? requestBody.max_output_tokens ?? requestBody.max_completion_tokens ?? requestBody.generationConfig?.maxOutputTokens).toBe(2048);
      const large = await adapter.turn({ ...input, turnId: randomUUID(), modelId: "large" }, () => {}, new AbortController().signal);
      expect(large.contextSnapshot?.contextWindowTokens).toBe(16000);
      expect(provider.requests).toHaveLength(4);
    } finally { await mastra.shutdown(); await provider.close(); rmSync(root, { recursive: true, force: true }); }
  }, 15000);
}
