import { randomUUID } from "node:crypto";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { expect, it, vi } from "vitest";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { MastraWorkbenchAdapter } from "../../src/mastra/workbench/workbench-adapter.js";
import { startModelProvider } from "../fixtures/model-provider.js";
import { WORKBENCH_TOOLS, isWorkbenchToolId, type WorkbenchRuntimeEvent, type WorkbenchRuntimeInput } from "@orbit/runtime-contracts";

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

it("Workflow 设计使用原生委派并沿用现有任务和产品操作回执", async () => {
  const taskId = "workflow-task";
  const goal = "保留固定角色，只修改汇总字段";
  const provider = await startModelProvider({ selectTool: body => {
    const names = body.tools?.map((tool: { function: { name: string } }) => tool.function.name) ?? [];
    return names.includes("agent-workflow-designer")
      ? { name: "agent-workflow-designer", input: { prompt: JSON.stringify({ goal, taskId }) } }
      : { name: "list_models", input: {} };
  }, text: () => "已更新汇总字段。" });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }) });
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    const { operationId, tool } = JSON.parse(String(init?.body));
    return Response.json({ ok: true, data: { id: operationId, tool, sessionId: "s", turnId: "t", status: "succeeded", resources: [], result: {
      taskId, revision: 4, design: { canSaveDraft: true, openQuestions: [] },
    } } });
  });
  const catalog = new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } });
  const adapter = new MastraWorkbenchAdapter({ mastra, catalog, env: {}, fetchImpl });
  try {
    const input: WorkbenchRuntimeInput = { sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), toolIds: ["design_agent", "design_workflow"], message: goal, sessionRevision: 4, history: [],
      tasks: [{ id: taskId, sessionId: "s", turnId: "earlier", kind: "workflow-design", goal: "设计汇总流程", status: "awaiting_user", resources: [], createdAt: 1, updatedAt: 1 }], resources: [], operations: [] };
    const result = await adapter.turn(input, () => {}, new AbortController().signal);
    expect(result.text).toBe("已更新汇总字段。");
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({ tool: "design_workflow", arguments: { taskId, message: goal } });
    const tools = provider.requests[0]!.body.tools.map((tool: { function: { name: string } }) => tool.function.name);
    expect(tools).toEqual(expect.arrayContaining(["agent-builder", "agent-workflow-designer"]));
    expect(tools).not.toContain("design_workflow");
    expect(JSON.stringify(provider.requests.at(-1)?.body.messages)).toContain("canSaveDraft");
    const lastRequest = provider.requests.length;
    await adapter.turn({ ...input, toolIds: ["list_models"] }, () => {}, new AbortController().signal);
    expect(provider.requests[lastRequest]?.body.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(["list_models"]);
    expect(JSON.parse(String(fetchImpl.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ tool: "list_models" });
  } finally { await mastra.shutdown(); await provider.close(); }
});

it.each([false, true])("空白会话按委派目标结束设计回合或继续生成草稿（继续=%s）", async continueAfterDesign => {
  const provider = await startModelProvider({ repeatTool: true, selectTool: body => {
    const replies = body.messages.filter((message: { role: string }) => message.role === "tool");
    if (replies.length === 0) return { name: "agent-workflow-designer", input: continueAfterDesign ? { continueAfterDesign: true } : {} };
    if (replies.length === 1 && continueAfterDesign) return { name: "save_workflow_design", input: { taskId: "flow", revision: 1 } };
  }, text: () => "主助手完成。" });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }) });
  const catalog = new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } });
  const input: WorkbenchRuntimeInput = { sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), toolIds: ["design_workflow", "save_workflow_design"],
    message: continueAfterDesign ? "设计出货复核流程，并直接生成草稿。" : "设计出货复核流程，先在右栏看方案。", sessionRevision: 0, history: [], tasks: [], resources: [], operations: [] };
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    const { operationId, tool } = JSON.parse(String(init?.body));
    return Response.json({ ok: true, data: { id: operationId, tool, sessionId: input.sessionId, turnId: input.turnId, status: "succeeded", resources: [],
      result: tool === "design_workflow" ? { taskId: "flow", revision: 1, design: { name: "出货复核", canSaveDraft: true, openQuestions: [] } }
        : { taskId: "flow", revision: 1, workflowDraftId: "draft" } } });
  });
  try {
    const adapter = new MastraWorkbenchAdapter({ mastra, catalog, env: {}, fetchImpl });
    const result = await adapter.turn(input, () => {}, new AbortController().signal);
    const calls = fetchImpl.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(calls[0]).toMatchObject({ tool: "design_workflow", arguments: { message: input.message } });
    expect(calls[0].arguments).not.toHaveProperty("continueAfterDesign");
    if (continueAfterDesign) {
      expect(calls[1]).toMatchObject({ tool: "save_workflow_design", arguments: { taskId: "flow", revision: 1 } });
      expect(result.text).toBe("主助手完成。");
    } else {
      expect(calls).toHaveLength(1);
      expect(provider.requests).toHaveLength(1);
      expect(result.text).toContain("已保存「出货复核」的 Workflow 方案");
    }
  } finally { await mastra.shutdown(); await provider.close(); }
});

it("设计委派没有候选时直接报告实际状态并保留澄清问题", async () => {
  const provider = await startModelProvider({ tool: { name: "agent-workflow-designer", input: {} }, text: () => "方案已经保存。" });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }) });
  const catalog = new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } });
  const input: WorkbenchRuntimeInput = { sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), toolIds: ["design_workflow"],
    message: "设计出货复核流程", sessionRevision: 0, history: [], tasks: [], resources: [], operations: [] };
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    const { operationId, tool } = JSON.parse(String(init?.body));
    return Response.json({ ok: true, data: { id: operationId, tool, sessionId: input.sessionId, turnId: input.turnId, status: "succeeded", resources: [],
      result: { taskId: "flow", design: null, reply: "最终需要仅输出中文，还是中英双语？" } } });
  });
  try {
    const adapter = new MastraWorkbenchAdapter({ mastra, catalog, env: {}, fetchImpl });
    const result = await adapter.turn(input, () => {}, new AbortController().signal);
    expect(result.text).toContain("尚未保存可审阅的 Workflow 方案");
    expect(result.text).toContain("最终需要仅输出中文，还是中英双语？");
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


it("详细需求委派后再次读取方案摘要，主助手可以完成回复且不重复写入", async () => {
  const detail = "专业职责字段仅供方案审阅";
  const title = "产品需求拆解助手";
  const requirement = "按模块拆解需求为可验收的用户故事，区分原文约束、歧义、依赖和风险。";
  const longRequest = Array.from({ length: 10 }, (_, index) => `${index + 1}. ${requirement}`).join("\n");
  const provider = await startModelProvider({
    repeatTool: true,
    selectTool: body => {
      const reads = body.messages.filter((message: { role: string }) => message.role === "tool").length;
      if (reads === 0) return { name: "agent-builder", input: { prompt: JSON.stringify({ goal: longRequest }) } };
      if (reads === 1) return { name: "get_agent_design", input: { taskId: "design-task" } };
    },
    text: () => `方案已准备好：${title}。请查看并确认。`,
  });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }) });
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    const { operationId, tool } = JSON.parse(String(init?.body));
    const plan = { name: title, description: "拆解需求与标记风险", systemPrompt: detail.repeat(100), preferences: "专业中文，保留原文依据。".repeat(35), modelId: "fixture/test", skillIds: [] };
    const result = { taskId: "design-task", designSessionId: "builder-design", revision: 1, plan, ...(tool === "design_agent"
      ? { reply: "请确认职责和边界。".repeat(60), executionUsage: { calls: 3, toolCalls: 2, reservedTokens: 31081 } }
      : { goal: longRequest, question: "请确认职责和边界。".repeat(60), taskStatus: "awaiting_user" }) };
    return Response.json({ ok: true, data: { id: operationId, sessionId: "s", turnId: "t", tool, status: "succeeded", result, resources: [] } });
  });
  const catalog = new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } });
  const adapter = new MastraWorkbenchAdapter({ mastra, catalog, env: {}, fetchImpl });
  const input: WorkbenchRuntimeInput = {
    sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), sessionRevision: 3,
    message: longRequest, toolIds: Object.keys(WORKBENCH_TOOLS).filter(isWorkbenchToolId), tasks: [], resources: [], operations: [],
    history: [{ ordinal: 1, message: "介绍自己", reply: "我是 Orbit 主助手。" }, { ordinal: 2, message: "我想设计一个需求拆解助手", reply: "请明确用途、输入、输出、职责、风格和边界。".repeat(23) }],
  };
  try {
    const result = await adapter.turn(input, () => {}, new AbortController().signal);
    expect(result.text).toContain(title);
    expect(result.progress.generation).toMatchObject({ calls: 3, completedCalls: 3 });
    expect(fetchImpl.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).tool)).toEqual(["design_agent", "get_agent_design"]);
    const finalPrompt = JSON.stringify(provider.requests.at(-1)?.body.messages);
    expect(finalPrompt).toContain(title);
    expect(finalPrompt).not.toContain(detail);
  } finally {
    await mastra.shutdown();
    await provider.close();
  }
}, 15000);


it("同一回合的工具详情挤满窗口时压缩回执，保留真实操作引用并继续生成", async () => {
  const provider = await startModelProvider({
    repeatTool: true,
    selectTool: body => {
      const results = body.messages.filter((message: { role: string }) => message.role === "tool").length;
      if (results < 3) return { name: "get_run", input: { runId: `run-${results + 1}` } };
    },
    text: () => "三项运行均已核对。",
  });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }) });
  const details = "活动详情和原始输出保存在运行记录。".repeat(400);
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    const { operationId, tool, arguments: args } = JSON.parse(String(init?.body));
    return Response.json({ ok: true, data: { id: operationId, sessionId: "s", turnId: "t", tool, status: "succeeded", result: { run: { id: args.runId, status: "succeeded", output: details } }, resources: [] } });
  });
  const catalog = new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } });
  const adapter = new MastraWorkbenchAdapter({ mastra, catalog, env: {}, fetchImpl });
  try {
    const result = await adapter.turn({ sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), sessionRevision: 1,
      message: "核对三次运行", toolIds: ["get_run"], tasks: [], resources: [], operations: [], history: [] }, () => {}, new AbortController().signal);
    expect(result.text).toBe("三项运行均已核对。");
    expect(result.progress.generation).toMatchObject({ calls: 4, completedCalls: 4 });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const prompt = JSON.stringify(provider.requests.at(-1)?.body.messages);
    expect(prompt).toContain("核对三次运行");
    expect(prompt).toContain("contextCompacted");
    for (const n of [1, 2, 3]) expect(prompt).toContain(`run-${n}`);
    expect(prompt.match(/活动详情和原始输出保存在运行记录。/g)?.length ?? 0).toBeLessThan(1200);
  } finally {
    await mastra.shutdown();
    await provider.close();
  }
}, 15000);

it("附件正文超出窗口时保留读取记录并提示分轮处理", async () => {
  const file = { id: "attachment", name: "report.txt", kind: "text", mediaType: "text/plain", bytes: 36_000, textChunks: 4 } as const;
  const provider = await startModelProvider({ repeatTool: true, selectTool: body => {
    const part = body.messages.filter((message: { role: string }) => message.role === "tool").length + 1;
    if (part <= file.textChunks) return { name: "read_message_file", input: { fileId: file.id, part } };
  }, text: () => "正文已全部处理。" });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }) });
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    const { operationId, tool, arguments: { part } } = JSON.parse(String(init?.body));
    return Response.json({ ok: true, data: { id: operationId, sessionId: "s", turnId: "t", tool, status: "succeeded", resources: [],
      // 第一段可在完整工具目录下进入模型，后续段落累积后才触发窗口限制。
      result: { file, part, text: `第 ${part} 段\n${"每个步骤都需要检查实际结果。".repeat(150)}` } } });
  });
  const catalog = new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } });
  const adapter = new MastraWorkbenchAdapter({ mastra, catalog, env: {}, fetchImpl });
  try {
    await expect(adapter.turn({ sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), sessionRevision: 1,
      message: "读取附件的全部正文", toolIds: Object.keys(WORKBENCH_TOOLS).filter(isWorkbenchToolId), files: [file], tasks: [], resources: [], operations: [], history: [] }, () => {}, new AbortController().signal))
      .rejects.toMatchObject({ code: "WORKBENCH_FILE_CONTEXT_LIMIT", message: expect.stringContaining("分轮处理") });
    expect(fetchImpl.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(provider.requests.at(-1)?.body.messages)).toContain("第 1 段");
  } finally {
    await mastra.shutdown();
    await provider.close();
  }
}, 15000);

it.each([
  { tool: "test_agent", input: { agentId: "agent", revision: 1, inputs: { input: "PRD" } } },
  { tool: "run_workflow", input: { workflowId: "workflow", revision: 1, inputs: {} } },
] as const)("$tool 返回运行 ID 后结束模型循环，交给运行面板跟踪", async ({ tool: launchTool, input: launchInput }) => {
  const provider = await startModelProvider({
    repeatTool: true,
    selectTool: body => {
      const names = body.tools?.map((tool: { function: { name: string } }) => tool.function.name) ?? [];
      if (!body.messages.some((message: { role: string }) => message.role === "tool")) {
        return { name: launchTool, input: launchInput };
      }
      if (names.includes("get_run")) return { name: "get_run", input: { runId: "run" } };
    },
    text: () => "试跑正在进行，可查看运行结果。",
  });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }) });
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    const { operationId, tool } = JSON.parse(String(init?.body));
    const start = tool === launchTool;
    return Response.json({ ok: true, data: { id: operationId, sessionId: "s", turnId: "t", tool, status: "succeeded",
      result: start ? { runId: "run", status: "running" } : { run: { id: "run", status: "running" } },
      resources: start ? [{ type: "run", id: "run" }] : [] } });
  });
  const catalog = new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } });
  const adapter = new MastraWorkbenchAdapter({ mastra, catalog, env: {}, fetchImpl });
  try {
    const result = await adapter.turn({ sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), sessionRevision: 1,
      message: "独立试跑并查看结果", toolIds: [launchTool, "get_run"], tasks: [], resources: [], operations: [], history: [] }, () => {}, new AbortController().signal);
    expect(result.text).toBe("已启动运行。你可以打开「查看结果」跟踪进度。");
    expect(fetchImpl.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).tool)).toEqual([launchTool]);
    expect(provider.requests).toHaveLength(1);
    expect(result.progress.generation).toMatchObject({ calls: 1, completedCalls: 1 });
  } finally {
    await mastra.shutdown();
    await provider.close();
  }
}, 15000);

it("查询用尽重试后按真实回执回复，模型不会把失败说成成功", async () => {
  const provider = await startModelProvider({ tool: { name: "list_agents", input: {} }, text: () => "已查询成功" });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }) });
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    const { operationId, tool } = JSON.parse(String(init?.body));
    return Response.json({ ok: true, data: { id: operationId, sessionId: "s", turnId: "t", tool, status: "failed", retryCount: 3,
      error: { code: "WORKBENCH_UNAVAILABLE", message: "查询暂不可用。" }, resources: [] } });
  });
  const catalog = new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } });
  const adapter = new MastraWorkbenchAdapter({ mastra, catalog, env: {}, fetchImpl });
  try {
    const result = await adapter.turn({ sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), sessionRevision: 1,
      message: "查询 Agent", toolIds: ["list_agents"], tasks: [], resources: [], operations: [], history: [] }, () => {}, new AbortController().signal);
    expect(result.text).toBe("查询 list_agents 未完成（已重试 3 次）。查询暂不可用。");
    expect(provider.requests).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledOnce();
  } finally {
    await mastra.shutdown();
    await provider.close();
  }
});

it("视觉模型通过真实 Mastra 收到消息图片，并且不携带内部附件授权", async () => {
  const provider = await startModelProvider({ textOnly: true, text: () => "收到图片" });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }) });
  const catalog = new ModelCatalog({ env: { TEST_MODEL_KEY: "test-model-key" }, config: { providers: { fixture: { provider: "openai", baseUrl: provider.baseUrl, apiKeyEnv: "TEST_MODEL_KEY" } } } });
  const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ4sAAAAASUVORK5CYII=", "base64"));
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(png, { headers: { "content-type": "image/png", "content-length": String(png.length) } }));
  const adapter = new MastraWorkbenchAdapter({ mastra, catalog, fetchImpl, env: {} });
  const input: WorkbenchRuntimeInput = { sessionId: "s", turnId: "t", grant: "g".repeat(64), modelId: "fixture/gpt-4o-mini", sessionRevision: 1,
    message: "请看附件中的图", toolIds: ["read_message_file"], files: [{ id: "image", name: "tiny.png", kind: "image", mediaType: "image/png", bytes: png.length }], history: [], tasks: [], operations: [], resources: [] };
  try {
    const result = await adapter.turn(input, () => {}, new AbortController().signal);
    expect(result.text).toBe("收到图片");
    expect(String(fetchImpl.mock.calls[0]?.[0])).toMatch(/\/workbench\/internal\/images\/image$/);
    const body = JSON.stringify(provider.requests[0]?.body);
    expect(body).toContain(`data:image/png;base64,${Buffer.from(png).toString("base64")}`);
    expect(body).not.toContain(input.grant);
  } finally { await mastra.shutdown(); await provider.close(); }
});

it.each([
  { tool: "run_workflow", input: { workflowId: "flow", revision: 2, inputs: { urgent: "true" } }, error: { code: "WORKBENCH_WORKFLOW_INPUT_INVALID", message: "紧急标记（urgent）应为 boolean，实际为 string。" } },
  { tool: "save_workflow_design", input: { taskId: "flow-task", revision: 2 }, error: { code: "WORKBENCH_DESIGN_PENDING", message: "请先确认：对外字段叫 text 还是 result？" } },
] as const)("主助手返回 $tool 明确的阻塞原因，并停止本轮写入", async ({ tool, input, error }) => {
  const provider = await startModelProvider({ tool: { name: tool, input } });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }) });
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => Response.json({ ok: true, data: { id: JSON.parse(String(init?.body)).operationId, sessionId: "s", turnId: "t", tool, status: "failed", resources: [], error } }));
  const catalog = new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } });
  const adapter = new MastraWorkbenchAdapter({ mastra, catalog, env: {}, fetchImpl });
  try {
    await expect(adapter.turn({ sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), toolIds: [tool], sessionRevision: 1, message: "继续当前流程", history: [], tasks: [], resources: [], operations: [] }, () => {}, new AbortController().signal)).rejects.toMatchObject(error);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(provider.requests).toHaveLength(1);
  } finally { await mastra.shutdown(); await provider.close(); }
});

it.each([
  { scenario: "原对话", message: "刚拒绝的那次出货复核，用它当时保存的完整输入，按这个 Workflow 的最新草稿再跑一次。我这次没有上传新文件，走到人工审批就等我。", launch: true },
  { scenario: "先启动再等待审批", message: "请按原输入复跑，如果走到人工审批就等我。", launch: true },
  { scenario: "显式指定运行", message: "请按原输入复跑运行 run-source。", multiple: true, launch: true },
  { scenario: "模型只回复成功", message: "请按原输入复跑。", textOnly: true },
  { scenario: "启动回执指向原运行", message: "请按原输入复跑。", invalidReceipt: true },
  { scenario: "多个候选", message: "请按原输入复跑。", multiple: true },
  { scenario: "否定请求", message: "先不要按原输入复跑，等我确认。" },
  { scenario: "询问能力", message: "能不能按原输入复跑？我先了解一下。" },
  { scenario: "同轮夹带修改", message: "请按原输入复跑，顺便修改草稿。" },
  { scenario: "条件请求", message: "如果我明天确认，再按原输入复跑。" },
])("主对话复跑以产品回执为准（$scenario）", async ({ message, launch, textOnly, multiple, invalidReceipt }) => {
  const provider = await startModelProvider({ tool: { name: "rerun_workflow", input: { sourceRunId: "run-source" } }, textOnly, text: () => "已成功复跑。" });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "workbench", level: LogLevel.ERROR }) });
  const catalog = new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } });
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    const { operationId, tool } = JSON.parse(String(init?.body));
    const runId = invalidReceipt ? "run-source" : "run-replay";
    return Response.json({ ok: true, data: { id: operationId, tool, sessionId: "s", turnId: "t", status: "succeeded",
      resources: [{ type: "run", id: runId }], result: { runId, sourceRunId: "run-source" } } });
  });
  const input: WorkbenchRuntimeInput = { sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), toolIds: ["run_workflow", "design_workflow", "get_run"],
    message, sessionRevision: 1, history: [], tasks: [], operations: [], resources: [{ type: "run", id: "run-source" }, ...(multiple ? [{ type: "run" as const, id: "run-other" }] : [])] };
  try {
    const events: WorkbenchRuntimeEvent[] = [];
    const result = await new MastraWorkbenchAdapter({ mastra, catalog, fetchImpl, env: {} }).turn(input, event => events.push(event), new AbortController().signal);
    if (launch || invalidReceipt) {
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({ tool: "run_workflow", arguments: { sourceRunId: "run-source" } });
      expect(provider.requests[0]!.body.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(["rerun_workflow"]);
    } else expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.text).toContain(launch ? "已按原输入发起新的运行" : "未");
    expect(events.filter(event => event.type === "text").map(event => event.delta).join("")).toBe(result.text);
    expect(result.text).not.toContain("已成功复跑");
  } finally { await mastra.shutdown(); await provider.close(); }
});

it.each(["启动", "文字冒报启动", "错用历史附件"] as const)("带附件的明确 Workflow 试跑以本轮回执为准（%s）", async scenario => {
  const provider = await startModelProvider({ repeatTool: true, textOnly: scenario === "文字冒报启动", text: () => "已启动运行。",
    selectTool: body => body.messages.some((message: { role: string }) => message.role === "tool")
      ? { name: "run_workflow", input: { workflowId: "flow-a", revision: 2, inputFiles: [{ inputKey: "text", fileId: scenario === "错用历史附件" ? "older" : "current" }] } }
      : { name: "get_workflow", input: { workflowId: "flow-a" } } });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "workbench", level: LogLevel.ERROR }) });
  const catalog = new ModelCatalog({ env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } } } });
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    const { operationId, tool } = JSON.parse(String(init?.body));
    const launch = tool === "run_workflow";
    return Response.json({ ok: true, data: { id: operationId, tool, sessionId: "s", turnId: "t", status: "succeeded",
      resources: launch ? [{ type: "run", id: "run-new" }] : [],
      result: launch ? { runId: "run-new", workflowId: "flow-a", revision: 2 } : { workflow: { id: "flow-a", revision: 2 } } } });
  });
  const file = { id: "current", name: "handover.txt", kind: "text", bytes: 8000, mediaType: "text/plain", textChunks: 4 } as const;
  const input: WorkbenchRuntimeInput = { sessionId: "s", turnId: "t", modelId: "fixture/test", grant: "g".repeat(64), sessionRevision: 1,
    message: "请试跑 Workflow「交接复核」（flow-a）。把 handover.txt 附件完整原文作为 text。到人工审批就等我。",
    files: [file], recentFiles: [{ ...file, id: "older" }], toolIds: ["get_workflow", "run_workflow", "read_message_file", "design_workflow"],
    history: [{ ordinal: 1, message: "先试跑单 Agent。", reply: "已启动运行。" }], tasks: [], resources: [], operations: [] };
  const adapter = new MastraWorkbenchAdapter({ mastra, catalog, fetchImpl, env: {} });
  try {
    const events: WorkbenchRuntimeEvent[] = [];
    const result = adapter.turn(input, event => events.push(event), new AbortController().signal);
    if (scenario === "错用历史附件") await expect(result).rejects.toMatchObject({ code: "WORKBENCH_TOOL_FAILED" });
    else await expect(result).resolves.toMatchObject({ text: expect.stringContaining(scenario === "启动" ? "已启动运行。" : "未收到 Workflow 试跑的启动回执") });
    expect(fetchImpl).toHaveBeenCalledTimes(scenario === "启动" ? 2 : scenario === "错用历史附件" ? 1 : 0);
    expect(provider.requests[0]!.body.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(["get_workflow", "run_workflow"]);
    if (scenario !== "启动") expect(events.filter(event => event.type === "text").map(event => event.delta).join("")).not.toContain("已启动运行");
  } finally { await mastra.shutdown(); await provider.close(); }
});
