import { randomUUID } from "node:crypto";
import { Mastra } from "@mastra/core/mastra";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { expect, it } from "vitest";
import type { AgentBuilderTurnInput } from "@orbit/runtime-contracts";
import { MastraAgentBuilderAdapter } from "../../src/mastra/builder/agent-builder-adapter.js";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { startModelProvider } from "../fixtures/model-provider.js";

for (const protocol of ["openai-compatible", "openai", "anthropic", "google", "deepseek"]) {
  it(`${protocol}：真实 SDK 工具循环校验用户引用，不能伪造人工来源`, async () => {
    const turnId = "sources-t1";
    const reference = { field: "preferences", messageId: turnId, quote: "简洁中文" };
    for (const scenario of ["cited", "suggestion", "foreign", "invented", "unpatched", "duplicate", "confirmed"] as const) {
      const requirements = scenario === "suggestion" ? undefined : scenario === "foreign" ? [{ ...reference, messageId: "foreign-turn" }]
        : scenario === "invented" ? [{ ...reference, quote: "使用正式英语" }]
        : scenario === "unpatched" ? [{ ...reference, field: "name" }]
        : scenario === "duplicate" ? [reference, reference]
        : scenario === "confirmed" ? [{ ...reference, confirmed: true }] : [reference];
      const provider = await startModelProvider({ tool: { name: "update_agent_plan", input: { preferences: "简洁中文", ...(requirements ? { requirements } : {}) } }, text: () => "已处理方案" });
      const mastra = new Mastra({ logger: new ConsoleLogger({ name: "builder-sources", level: LogLevel.ERROR }) });
      const adapter = new MastraAgentBuilderAdapter({ mastra, catalog: new ModelCatalog({ env: { FIXTURE_KEY: "fixture-key" }, config: { providers: { fixture: { provider: protocol, baseUrl: provider.baseUrl, apiKeyEnv: "FIXTURE_KEY" } } } }), policy: { selectModel: async (_role, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: async () => null, finalizeUsage: async () => {} } });
      const input: AgentBuilderTurnInput = { sessionId: randomUUID(), turnId, modelId: "fixture/test-model", message: "请使用简洁中文回答", history: [], plan: { name: "翻译", description: "", systemPrompt: "翻译英文为中文", preferences: "", modelId: "fixture/test-model", skillIds: [] }, catalog: { models: [{ reference: "fixture/test-model", name: "QA" }], skills: [] }, planSources: { name: { kind: "manual", revision: 1, at: 1 } } };
      try {
        const result = await adapter.turn(input, () => {}, new AbortController().signal);
        expect(provider.requests).toHaveLength(2);
        const body = JSON.stringify(provider.requests[0]!.body);
        expect(body).toContain(`本轮用户消息 ID：${turnId}`); expect(body).toContain("字段来源资料");
        if (scenario === "cited" || scenario === "suggestion") {
          expect(result.plan.preferences).toBe("简洁中文"); expect(result.operations[0]?.status).toBe("succeeded");
          expect(result.operations[0]?.requirements).toEqual(scenario === "cited" ? [reference] : undefined);
        } else {
          expect(result.plan).toEqual(input.plan); expect(result.operations[0]?.status).toBe("failed");
          expect(result.operations[0]?.requirements).toBeUndefined(); expect(result.operations[0]?.fields).toEqual([]);
        }
        expect(Object.keys(mastra.listAgents())).toHaveLength(0);
      } finally { await mastra.shutdown(); await provider.close(); }
    }
  }, 20000);
}
