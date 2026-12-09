import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { ModelConnectionStore } from "../../src/services/model-connection-store.js";
import { OrbitMastraAgentExecutionResolver, type MastraAgentExecutionResolver } from "../../src/mastra/agents/execution-resolver.js";
import { MastraAgentDefinitionRegistry } from "../../src/mastra/agents/definition-registry.js";
import { summarizeBuilderHistory } from "../../src/mastra/builder/builder-summary.js";

it.skipIf(!process.env.ORBIT_WORKBENCH_SUMMARY_LIVE)("云端独立归纳完整 JSON，保留可核对的任务约束", async () => {
  const root = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT, modelId = process.env.ORBIT_WORKBENCH_LIVE_MODEL;
  if (!root || !modelId) throw new Error("需要显式模型和连接目录。");
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "summary-live", level: LogLevel.ERROR }) });
  const registered = new Set<string>();
  const registry = new MastraAgentDefinitionRegistry({ mastra: { addAgent: (agent, key) => { registered.add(key ?? agent.id); return mastra.addAgent(agent, key); } } });
  const actual = new OrbitMastraAgentExecutionResolver({ registry, modelCatalog: new ModelCatalog({ connections: new ModelConnectionStore(root) }), defaultModel: modelId, modelPolicyService: { selectModel: async (_role, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: async () => null, finalizeUsage: async () => {} }, promptSource: { core: "", tools: [], skills: [], rules: [] }, resolveTools: async () => ({}) });
  const resolver: MastraAgentExecutionResolver = { sessionMemory: false, resolve: async (command, identity) => {
    const resolved = await actual.resolve(command, identity);
    return { ...resolved, executor: { ...resolved.executor, generate: async (messages, options) => {
      const result = await resolved.executor.generate(messages, options);
      console.log("SUMMARY_LIVE_DIAGNOSTIC", JSON.stringify({ finishReason: result.finishReason, textChars: result.text.length, usage: { inputTokens: result.totalUsage.inputTokens, outputTokens: result.totalUsage.outputTokens, reasoningTokens: result.totalUsage.reasoningTokens } }));
      return result;
    } } };
  } };
  try {
    const memory = await summarizeBuilderHistory({ resolver, modelId, sessionId: randomUUID(), signal: AbortSignal.timeout(60000), secrets: [], processors: [], messages: [
      { id: "w1-user", role: "user", content: "设计翻译助手，翻译保留 Orbit 和数字；另一个报告助手只用真实数据。两个任务分开。", at: 1 },
      { id: "w1-assistant", role: "assistant", content: "翻译和报告任务已分别设计，请确认前缀？", at: 2 },
      { id: "w2-user", role: "user", content: "只记录背景，不修改任一任务配置。" + "团队希望清晰的设计过程，独立任务与产物，最新方案以服务端为准。".repeat(30), at: 3 },
      { id: "w2-assistant", role: "assistant", content: "背景已记录。", at: 4 },
    ] });
    expect(memory.summary).toContain("翻译"); expect(memory.summary).toContain("报告"); expect(memory.confirmedConstraints.some(fact => fact.sourceMessageId === "w1-user")).toBe(true);
  } finally { for (const id of registered) mastra.removeAgent(id); await mastra.shutdown(); }
}, 70000);
