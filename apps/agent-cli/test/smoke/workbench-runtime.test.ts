import { randomUUID } from "node:crypto";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { expect, it, vi } from "vitest";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { MastraWorkbenchAdapter } from "../../src/mastra/workbench/workbench-adapter.js";
import { startModelProvider } from "../fixtures/model-provider.js";
import type { WorkbenchRuntimeEvent, WorkbenchRuntimeInput } from "@orbit/runtime-contracts";

for (const protocol of ["openai-compatible", "anthropic", "google"]) {
  it(`${protocol}：主助手使用真实 Mastra 工具循环，授权与宿主工具不进入模型上下文`, async () => {
    const provider = await startModelProvider({ tool: { name: "create_agent", input: { name: "译者", systemPrompt: "翻译技术文档", modelId: "qa" } }, text: () => "已创建 fixture-key" });
    const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "workbench", level: LogLevel.ERROR }) });
    const catalog = new ModelCatalog({ env: { TEST_KEY: "fixture-key" }, config: { providers: { fixture: { provider: protocol, baseUrl: provider.baseUrl, apiKeyEnv: "TEST_KEY" } } } });
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
      const { operationId, tool } = JSON.parse(String(init?.body));
      return Response.json({ ok: true, data: { id: operationId, tool, sessionId: input.sessionId, turnId: input.turnId, status: "succeeded", result: { agent: { id: "created", revision: 0 } }, resources: [{ type: "agent", id: "created" }] } });
    });
    const adapter = new MastraWorkbenchAdapter({ mastra, catalog, fetchImpl, env: { ORBIT_WORKBENCH_BFF_URL: "http://127.0.0.1:9998", AGENT_SERVICE_TOKEN: "service-token-for-test-0123456789abcdef" }, policy: { selectModel: async (_role, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: vi.fn(), finalizeUsage: vi.fn() } });
    const input: WorkbenchRuntimeInput = { sessionId: randomUUID(), turnId: randomUUID(), modelId: "fixture/test-model", grant: "g".repeat(64), toolIds: ["create_agent"], sessionRevision: 1, message: "创建翻译助手", history: [{ ordinal: 1, message: "保留术语", reply: "好的" }], tasks: [], resources: [], operations: [] };
    try {
      const events: WorkbenchRuntimeEvent[] = [];
      const result = await adapter.turn(input, event => events.push(event), new AbortController().signal);
      expect(result.text).toBe("已创建 [REDACTED]"); expect(result.progress.generation).toMatchObject({ calls: 2, completedCalls: 2 });
      expect(fetchImpl).toHaveBeenCalledOnce();
      const [url, request] = fetchImpl.mock.calls[0]!;
      expect(String(url)).toBe("http://127.0.0.1:9998/api/workbench/internal/tools");
      expect(new Headers(request?.headers).get("X-Orbit-Workbench-Grant")).toBe(input.grant);
      expect(new Headers(request?.headers).get("Authorization")).toContain("service-token-for-test-");
      expect(JSON.parse(String(request?.body))).toMatchObject({ tool: "create_agent", operationId: expect.stringMatching(/^[a-f0-9]{64}$/) });
      const body = JSON.stringify(provider.requests.map(request => request.body));
      for (const forbidden of [input.grant, "service-token-for-test-", "subagent_spawn", "bash", "list_skills", "run_workflow", "http://127.0.0.1:9998"]) expect(body).not.toContain(forbidden);
      expect(body).toContain("保留术语"); expect(body).toContain("Orbit 工作台主助手");
      expect(events.filter(event => event.type === "text").map(event => event.delta).join("")).toBe(result.text);
      expect(Object.keys(mastra.listAgents())).toHaveLength(0);
      provider.state.hold = true;
      const controller = new AbortController();
      const pending = adapter.turn({ ...input, turnId: randomUUID() }, () => {}, controller.signal);
      const rejected = expect(pending).rejects.toThrow();
      await vi.waitFor(() => expect(provider.requests).toHaveLength(3)); controller.abort(); await rejected;
      expect(Object.keys(mastra.listAgents())).toHaveLength(0);
    } finally { await mastra.shutdown(); await provider.close(); }
  }, 15000);
}
it("模型发出未授权字段时不调用 BFF，工具失败不能被随后文本伪装成完成", async () => {
  const provider = await startModelProvider({ tool: { name: "create_agent", input: { name: "bad", systemPrompt: "bad", modelId: "qa", allowedToolIds: ["bash"] } } });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "workbench", level: LogLevel.ERROR }) });
  const fetchImpl = vi.fn<typeof fetch>();
  const adapter = new MastraWorkbenchAdapter({ mastra, fetchImpl, env: {}, catalog: new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } }), policy: { selectModel: async (_r, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: vi.fn(), finalizeUsage: vi.fn() } });
  try {
    await expect(adapter.turn({ sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), toolIds: ["create_agent"], sessionRevision: 1, message: "创建", history: [], tasks: [], resources: [], operations: [] }, () => {}, new AbortController().signal)).rejects.toMatchObject({ code: "WORKBENCH_TOOL_FAILED" });
    expect(fetchImpl).not.toHaveBeenCalled(); expect(Object.keys(mastra.listAgents())).toHaveLength(0);
  } finally { await mastra.shutdown(); await provider.close(); }
});

it("产品操作未成功时，模型随后声称完成也不能提交成功回合", async () => {
  const provider = await startModelProvider({ tool: { name: "create_agent", input: { name: "译者", systemPrompt: "翻译", modelId: "qa" } }, text: () => "已创建成功" });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "workbench", level: LogLevel.ERROR }) });
  const adapter = new MastraWorkbenchAdapter({ mastra, env: {}, fetchImpl: async () => Response.json({ ok: true, data: { id: "failed", sessionId: "s", turnId: "t", tool: "create_agent", status: "reconciliation_required", resources: [], error: { code: "WORKBENCH_OPERATION_FAILED", message: "待核对" } } }), catalog: new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } }), policy: { selectModel: async (_r, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: vi.fn(), finalizeUsage: vi.fn() } });
  try {
    await expect(adapter.turn({ sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), toolIds: ["create_agent"], sessionRevision: 1, message: "创建", history: [], tasks: [], resources: [], operations: [] }, () => {}, new AbortController().signal)).rejects.toMatchObject({ code: "WORKBENCH_TOOL_FAILED" });
    expect(provider.requests).toHaveLength(1); expect(Object.keys(mastra.listAgents())).toHaveLength(0);
  } finally { await mastra.shutdown(); await provider.close(); }
});

it("真实 Mastra：主历史独立无工具归纳，摘要进入下轮上下文，统计累计且失败不隐式重试", async () => {
  const provider = await startModelProvider({ textOnly: true, text: body => JSON.stringify(body).includes("你只归纳历史设计资料")
    ? JSON.stringify({ summary: "翻译保留 Orbit 和数字；报告只用真实数据，两个任务独立。", confirmedConstraintIds: ["c0"], openQuestionIds: [] })
    : "已找回翻译任务，保留 Orbit 和数字。" });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "workbench", level: LogLevel.ERROR }) });
  const adapter = new MastraWorkbenchAdapter({ mastra, catalog: new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } }), policy: { selectModel: async (_r, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: vi.fn(), finalizeUsage: vi.fn() } });
  const input: WorkbenchRuntimeInput = { sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), toolIds: ["create_agent"], sessionRevision: 1, message: "回到翻译任务", tasks: [], resources: [], operations: [], history: Array.from({ length: 12 }, (_, i) => ({ ordinal: i + 1, message: i === 0 ? "翻译保留 Orbit 和数字" : `历史要求${i} ${"详细讨论".repeat(100)}`, reply: `历史答复${i} ${"方案解释".repeat(100)}` })) };
  try {
    const result = await adapter.turn(input, () => {}, new AbortController().signal);
    const summaries = result.progress.summary.calls;
    expect(summaries).toBeGreaterThanOrEqual(1); expect(result.progress.summary.completedCalls).toBe(summaries); expect(result.progress.generation.calls).toBe(1);
    expect(provider.requests).toHaveLength(summaries + 1);
    expect(provider.requests[0]!.body.tools ?? []).toHaveLength(0);
    expect(JSON.stringify(provider.requests.at(-1)!.body)).toContain("跨任务历史资料");
    expect(result.memory?.confirmedConstraints[0]?.sourceMessageId).toBe("w1-user");
    expect(result.contextSnapshot.summaryCalls).toBe(summaries); expect(Object.keys(mastra.listAgents())).toHaveLength(0);
    provider.state.statusCode = 500;
    await expect(adapter.turn({ ...input, history: [] }, () => {}, new AbortController().signal)).rejects.toThrow();
    expect(provider.requests).toHaveLength(summaries + 2);
  } finally { await mastra.shutdown(); await provider.close(); }
});

it("失败工具立即终止当前回合，包含累计子任务用量时也不再次发模型请求", async () => {
  const provider = await startModelProvider({ tool: { name: "agent-builder", input: { prompt: JSON.stringify({ goal: "设计翻译" }) } }, text: () => "不应继续调用" });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "failed-budget", level: LogLevel.ERROR }) });
  let resultTurnId = "t";
  const adapter = new MastraWorkbenchAdapter({ mastra, env: {}, fetchImpl: async (_url, init) => Response.json({ ok: true, data: { id: resultTurnId === "t" ? JSON.parse(String(init?.body)).operationId : "old-operation", sessionId: "s", turnId: resultTurnId, tool: "design_agent", status: resultTurnId === "t" ? "failed" : "reconciliation_required", resources: [], result: { executionUsage: { calls: 15, reservedTokens: 120000, toolCalls: 3 } }, error: { code: "WORKBENCH_DESIGN_FAILED", message: "设计失败" } } }), catalog: new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } }), policy: { selectModel: async (_r, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: vi.fn(), finalizeUsage: vi.fn() } });
  try {
    await expect(adapter.turn({ sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), toolIds: ["design_agent"], message: "设计翻译", sessionRevision: 1, history: [], tasks: [], resources: [], operations: [] }, () => {}, new AbortController().signal)).rejects.toMatchObject({ code: "WORKBENCH_TOOL_FAILED" });
    expect(provider.requests).toHaveLength(1); expect(Object.keys(mastra.listAgents())).toHaveLength(0);
    resultTurnId = "previous";
    await expect(adapter.turn({ sessionId: "s", turnId: "current", sessionRevision: 2, modelId: "fixture/test", grant: "g".repeat(64), toolIds: ["design_agent"], message: "核对旧操作", history: [], tasks: [], resources: [], operations: [] }, () => {}, new AbortController().signal)).rejects.toMatchObject({ code: "WORKBENCH_TOOL_FAILED" });
    expect(provider.requests).toHaveLength(2);
  } finally { await mastra.shutdown(); await provider.close(); }
});

it("原生配置委派的无效目标参数在启动专业任务之前被拒绝", async () => {
  const provider = await startModelProvider({ tool: { name: "agent-builder", input: { prompt: JSON.stringify({ goal: "设计翻译", designSessionId: "foreign" }) } } });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "workbench", level: LogLevel.ERROR }) });
  const fetchImpl = vi.fn<typeof fetch>();
  const adapter = new MastraWorkbenchAdapter({ mastra, fetchImpl, env: {}, catalog: new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } }), policy: { selectModel: async (_r, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: vi.fn(), finalizeUsage: vi.fn() } });
  try {
    await expect(adapter.turn({ sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), toolIds: ["design_agent"], message: "设计翻译", sessionRevision: 1, history: [], tasks: [], resources: [], operations: [] }, () => {}, new AbortController().signal)).rejects.toMatchObject({ code: "WORKBENCH_TOOL_FAILED", message: expect.stringContaining("配置委派的 prompt") });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(1);
  } finally { await mastra.shutdown(); await provider.close(); }
});

it("模型策略拒绝后直接返回预算错误，不发送供应商请求", async () => {
  const provider = await startModelProvider({ textOnly: true, text: () => "不应执行" });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }) });
  const adapter = new MastraWorkbenchAdapter({
    mastra,
    env: {},
    catalog: new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } }),
    policy: { selectModel: async (_role, model) => ({ model, budgetAction: "deny" }), selectFallbackModel: vi.fn(), finalizeUsage: vi.fn() },
  });
  try {
    const input: WorkbenchRuntimeInput = { sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), toolIds: ["create_agent"], sessionRevision: 1, message: "创建助手", history: [], tasks: [], resources: [], operations: [] };
    await expect(adapter.turn(input, () => {}, new AbortController().signal)).rejects.toMatchObject({ code: "WORKBENCH_MODEL_BUDGET" });
    expect(provider.requests).toHaveLength(0);
  } finally {
    await mastra.shutdown();
    await provider.close();
  }
});

it.each([
  { scenario: "HTTP 503", callback: () => new Response("Unavailable", { status: 503 }) },
  { scenario: "网络中断", callback: () => { throw new TypeError("fetch failed"); } },
  { scenario: "空 JSON", callback: () => Response.json(null) },
  { scenario: "正文误报成功但缺少操作 ID", callback: () => Response.json({ ok: true, data: { sessionId: "s", turnId: "t", tool: "create_agent", status: "succeeded", resources: [] } }) },
  { scenario: "收到另一个操作的成功回执", callback: () => Response.json({ ok: true, data: { id: "wrong-operation", sessionId: "s", turnId: "t", tool: "create_agent", status: "succeeded", resources: [] } }) },
])("BFF 回调异常（$scenario）时，Mastra 回合失败且只发起一次写入", async ({ callback }) => {
  const provider = await startModelProvider({ tool: { name: "create_agent", input: { name: "译者", systemPrompt: "翻译", modelId: "qa" } }, text: () => "已创建成功" });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "workbench", level: LogLevel.ERROR }) });
  const fetchImpl = vi.fn<typeof fetch>(async () => callback());
  const adapter = new MastraWorkbenchAdapter({ mastra, fetchImpl, env: {}, catalog: new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } }), policy: { selectModel: async (_r, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: vi.fn(), finalizeUsage: vi.fn() } });
  try {
    const events: WorkbenchRuntimeEvent[] = [];
    await expect(adapter.turn({ sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), toolIds: ["create_agent"], sessionRevision: 1, message: "创建", history: [], tasks: [], resources: [], operations: [] }, event => events.push(event), new AbortController().signal)).rejects.toMatchObject({ code: "WORKBENCH_TOOL_FAILED" });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(provider.requests).toHaveLength(1);
    expect(events).not.toContainEqual(expect.objectContaining({ type: "text" }));
  } finally { await mastra.shutdown(); await provider.close(); }
});
