import { randomUUID } from "node:crypto";
import { Mastra } from "@mastra/core/mastra";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { afterEach, expect, it, vi } from "vitest";
import { BUILDER_RUN_LIMITS, type AgentBuilderEvent, type AgentBuilderTurnInput } from "@orbit/runtime-contracts";
import { MastraAgentBuilderAdapter } from "../../src/mastra/builder/agent-builder-adapter.js";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { startModelProvider } from "../fixtures/model-provider.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { vi.useRealTimers(); for (const close of cleanup.splice(0)) await close(); });
async function fixture(options: Parameters<typeof startModelProvider>[0] = {}) {
  const provider = await startModelProvider(options);
  const mastra = new Mastra({ logger: new ConsoleLogger({ name: "run-control", level: LogLevel.ERROR }) });
  cleanup.push(async () => { await mastra.shutdown(); await provider.close(); });
  const adapter = new MastraAgentBuilderAdapter({ mastra, catalog: new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } }), policy: { selectModel: async (_role, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: async () => null, finalizeUsage: async () => {} } });
  const input: AgentBuilderTurnInput = { sessionId: randomUUID(), turnId: randomUUID(), modelId: "fixture/test-model", message: "修改偏好", history: [], plan: { name: "翻译", description: "", systemPrompt: "翻译成中文", preferences: "", modelId: "fixture/test-model", skillIds: [] }, catalog: { models: [{ reference: "fixture/test-model", name: "QA" }], skills: [] } };
  const events: AgentBuilderEvent[] = [];
  const send = (signal = new AbortController().signal) => adapter.turn(input, event => events.push(event), signal);
  const lastProgress = () => events.filter(event => event.type === "progress").at(-1)?.progress;
  return { provider, mastra, send, lastProgress, events };
}
it("上游没有用量时，真实 SDK 完成调用仍保持未知，不冒充零消耗", async () => {
  const qa = await fixture({ omitUsage: true, textOnly: true, text: () => "方案说明" });
  const result = await qa.send();
  expect(result.progress?.generation).toEqual({ calls: 1, completedCalls: 1, knownUsageCalls: 0 });
  expect(result.progress).toEqual(qa.lastProgress()); expect(qa.provider.requests).toHaveLength(1);
});
it("工具后下一次模型失败，保留已知用量及失败请求，不返回候选方案", async () => {
  const qa = await fixture({ tool: { name: "update_agent_plan", input: { preferences: "简洁中文" } }, text: body => {
    if (JSON.stringify(body).includes('"role":"tool"')) qa.provider.state.statusCode = 403;
    return "方案说明";
  } });
  await expect(qa.send()).rejects.toMatchObject({ code: "BUILDER_MODEL_FAILED" });
  expect(qa.lastProgress()?.generation).toEqual({ calls: 2, completedCalls: 2, knownUsageCalls: 1, inputTokens: 8, outputTokens: 4 });
  expect(qa.events.some(event => event.type === "operation")).toBe(true);
  expect(qa.provider.requests).toHaveLength(2); expect(Object.keys(qa.mastra.listAgents())).toHaveLength(0);
});
it("连续工具循环到第八步结束，不发第九次模型请求", async () => {
  const qa = await fixture({ repeatTool: true, tool: { name: "read_agent_plan", input: {} } });
  await expect(qa.send()).rejects.toMatchObject({ code: "BUILDER_STEP_LIMIT" });
  expect(qa.provider.requests).toHaveLength(BUILDER_RUN_LIMITS.maxSteps);
  expect(qa.lastProgress()?.generation).toEqual({ calls: 8, completedCalls: 8, knownUsageCalls: 8, inputTokens: 64, outputTokens: 32 });
  expect(Object.keys(qa.mastra.listAgents())).toHaveLength(0);
});
it.each(["cancel", "timeout"] as const)("%s 中止实际待响应请求，未返回用量不伪造", async mode => {
  const qa = await fixture(); qa.provider.state.hold = true;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const controller = new AbortController(); const pending = qa.send(controller.signal);
  const rejected = mode === "timeout" ? expect(pending).rejects.toMatchObject({ code: "BUILDER_TIMEOUT" }) : expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(qa.provider.requests).toHaveLength(1));
  if (mode === "timeout") await vi.advanceTimersByTimeAsync(BUILDER_RUN_LIMITS.timeoutMs + 1); else controller.abort();
  await rejected;
  expect(qa.lastProgress()?.generation).toEqual({ calls: 1, completedCalls: 0, knownUsageCalls: 0 });
  expect(Object.keys(qa.mastra.listAgents())).toHaveLength(0);
});
