import { randomUUID } from "node:crypto";
import { Mastra } from "@mastra/core/mastra";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { expect, it } from "vitest";
import type { AgentBuilderEvent, AgentBuilderTurnInput } from "@orbit/runtime-contracts";
import { MastraAgentBuilderAdapter } from "../../src/mastra/builder/agent-builder-adapter.js";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { startModelProvider } from "../fixtures/model-provider.js";
import { builderWorkflowFixture } from "../fixtures/builder-workflow-design.js";
for (const protocol of ["openai-compatible", "openai", "anthropic", "google", "deepseek"]) it(`${protocol}：WORKFLOW 多轮设计使用真实工具，不发布、不运行，Agent 模式不能越权使用流程工具`, async () => {
  const design = builderWorkflowFixture();
  const provider = await startModelProvider({ tool: { name: "update_workflow_design", input: { design } }, text: () => "已更新流程设计；角色尚待独立验证。" });
  const mastra = new Mastra({ logger: new ConsoleLogger({ name: "workflow-builder", level: LogLevel.ERROR }) });
  const adapter = new MastraAgentBuilderAdapter({ mastra, catalog: new ModelCatalog({ env: { QA_KEY: "fixture-key" }, config: { providers: { fixture: { provider: protocol, baseUrl: provider.baseUrl, apiKeyEnv: "QA_KEY" } } } }), policy: { selectModel: async (_role, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: async () => null, finalizeUsage: async () => {} } });
  const input: AgentBuilderTurnInput = { mode: "workflow", sessionId: randomUUID(), turnId: randomUUID(), modelId: "fixture/test-model", message: "输入英文，输出译文和审校，先串行。", history: [], plan: { name: "", description: "", systemPrompt: "", preferences: "", modelId: "fixture/test-model", skillIds: [] }, catalog: { models: [{ reference: "fixture/test-model", name: "QA" }], skills: [], agents: [] } };
  try {
    const first = await adapter.turn(input, () => {}, new AbortController().signal);
    expect(JSON.stringify(provider.requests[0]!.body)).toMatch(/用户已指定的入参名称和来源.*inputBindings/);
    expect(JSON.stringify(provider.requests[0]!.body)).toMatch(/merge\.result.*按分支 ID 索引.*succeeded.*output.*failed.*error/);
    expect(first.workflowDesign).toEqual(design); expect(first.operations[0]).toMatchObject({ tool: "update_workflow_design", status: "succeeded", call: { effect: "candidate" } });
    const second = await adapter.turn({ ...input, turnId: randomUUID(), workflowDesign: first.workflowDesign, history: [{ id: "u1", role: "user", content: input.message, at: 1 }, { id: "a1", role: "assistant", content: first.text, at: 2 }], message: "保持角色，只调整审校顺序" }, () => {}, new AbortController().signal);
    expect(second.workflowDesign?.roles).toEqual(first.workflowDesign?.roles); expect(provider.requests).toHaveLength(4);
    expect(JSON.stringify(provider.requests[2]!.body)).toContain("当前流程设计资料");
    const events: AgentBuilderEvent[] = [];
    await expect(adapter.turn({ ...input, mode: "agent", turnId: randomUUID() }, event => events.push(event), new AbortController().signal)).rejects.toMatchObject({ code: "BUILDER_TOOL_REJECTED" });
    expect(events.some(event => event.type === "operation" && event.operation.status === "succeeded")).toBe(false);
    expect(Object.keys(mastra.listAgents())).toHaveLength(0);
  } finally { await mastra.shutdown(); await provider.close(); }
}, 15000);
