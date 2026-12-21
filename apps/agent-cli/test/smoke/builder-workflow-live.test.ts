import { createBuilderProductRuntime } from "../fixtures/builder-product-runtime.js";
import { randomUUID } from "node:crypto";
import { Mastra } from "@mastra/core/mastra";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { builtinNodeRegistry } from "@orbit/workflow-core";
import { expect, it, vi } from "vitest";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { ModelConnectionStore } from "../../src/services/model-connection-store.js";
import { MastraAgentBuilderAdapter } from "../../src/mastra/builder/agent-builder-adapter.js";
import { previewBuilderWorkflowDesign, type AgentBuilderTurnInput } from "@orbit/runtime-contracts";
/** 显式启用会调用既有模型；仅使用内存设计，不写入产品配置或修改模型连接。 */
it.skipIf(!process.env.ORBIT_BUILDER_WORKFLOW_LIVE)("真实模型：先澄清再协作设计，下一轮保留角色并调整流程", async () => {
  const catalog = new ModelCatalog({ connections: new ModelConnectionStore(process.env.ORBIT_BUILDER_WORKFLOW_LIVE_CONNECTION_ROOT) });
  const available = catalog.listConnections(); const modelId = process.env.ORBIT_BUILDER_WORKFLOW_LIVE_MODEL ?? available.connections[0]?.reference;
  if (!modelId) throw new Error("需要已有模型连接。");
  const mastra = new Mastra({ logger: new ConsoleLogger({ name: "workflow-live", level: LogLevel.ERROR }) });
  const adapter = new MastraAgentBuilderAdapter({ mastra, catalog, policy: { selectModel: async (_role, model) => ({ model, budgetAction: "allow" }), selectFallbackModel: async () => null, finalizeUsage: async () => {} } });
  const input: AgentBuilderTurnInput = { mode: "workflow", sessionId: randomUUID(), turnId: randomUUID(), modelId, message: "我想做一个翻译流程，但还没想清楚输入输出。先跟我讨论，不要立刻生成方案。", history: [], plan: { name: "", description: "", systemPrompt: "", preferences: "", modelId, skillIds: [] }, catalog: { models: [{ reference: modelId, name: "验收模型" }], agents: [], skills: [], workflowNodes: builtinNodeRegistry.list().filter(definition => ["start", "end", "agent", "condition", "parallel", "merge", "variable", "template"].includes(definition.type)).map(definition => ({ type: definition.type, label: definition.label, configSchema: definition.configSchema, defaultConfig: definition.createDefaultConfig(), ports: definition.type === "agent" ? builtinNodeRegistry.get("agent")!.createPorts(builtinNodeRegistry.get("agent")!.createDefaultConfig()) : {} })) } };
  const trace = (event: import("@orbit/runtime-contracts").AgentBuilderEvent) => {
    if (event.type === "operation") console.log("WORKFLOW_LIVE_TRACE", JSON.stringify({ tool: event.operation.tool, status: event.operation.status, detail: event.operation.detail }));
    if (event.type === "progress") console.log("WORKFLOW_LIVE_PROGRESS", JSON.stringify(event.progress));
  };
  try {
    const first = await adapter.turn(input, trace, AbortSignal.timeout(60000));
    expect(first.text.trim()).not.toBe(""); expect(first.workflowDesign).toBeUndefined();
    const message = "已经确定：输入一个英文字符串 text，先 translator 角色将英文译中文保留 Orbit 和数字，再 reviewer 角色检查译文术语与数字，输出审校结果。两角色都用当前可用模型，无 Skill，不增加工具。每个角色提供一句英文作为 testInputs。名称为术语翻译审校，所有问题已确认，现在用工具保存完整串行 Workflow 设计，随后由我独立试跑角色。";
    const second = await adapter.turn({ ...input, turnId: randomUUID(), message, history: [{ id: "u1", role: "user", content: input.message, at: 1 }, { id: "a1", role: "assistant", content: first.text, at: 2 }] }, trace, AbortSignal.timeout(60000));
    expect(second.workflowDesign?.roles).toHaveLength(2); expect(second.workflowDesign?.openQuestions).toEqual([]);
    expect(previewBuilderWorkflowDesign(second.workflowDesign!).ok).toBe(true);
    expect(second.operations.some(operation => operation.tool === "update_workflow_design" && operation.status === "succeeded")).toBe(true);
    const third = await adapter.turn({ ...input, turnId: randomUUID(), workflowDesign: second.workflowDesign, history: [{ id: "u2", role: "user", content: message, at: 3 }, { id: "a2", role: "assistant", content: second.text, at: 4 }], message: "保持角色职责、模型、技能和所有输入输出都不变，只把流程名称改成术语翻译审校正式版，使用工具更新。" }, trace, AbortSignal.timeout(60000));
    expect(third.workflowDesign?.draft.name).toBe("术语翻译审校正式版"); expect(third.workflowDesign?.roles).toEqual(second.workflowDesign?.roles);
    const product = await createBuilderProductRuntime({ connectionRoot: process.env.ORBIT_BUILDER_WORKFLOW_LIVE_CONNECTION_ROOT });
    try {
      let session = await product.builder.create({ mode: "workflow", modelId });
      session = await product.workflow.update(session.id, session.revision, third.workflowDesign);
      for (const role of third.workflowDesign!.roles) {
        session = await product.workflow.prepareRole(session.id, session.revision, role.id);
        session = await product.workflow.testRole(session.id, session.revision, role.id);
        await vi.waitFor(async () => expect((await product.workflow.status(session.id)).roles.find(item => item.roleId === role.id)?.status).toBe("succeeded"), { timeout: 60000, interval: 250 });
      }
      session = await product.workflow.materialize(session.id, session.revision);
      const draft = product.workflows.getDraft(session.workflowDraftId!);
      const inputNode = draft.nodes.find(node => node.kind === "builtin" && node.type === "start");
      if (!inputNode || inputNode.kind !== "builtin" || inputNode.type !== "start") throw new Error("missing start");
      const run = await product.runs.start({ workflowId: draft.id, mode: "draft", inputs: Object.fromEntries(inputNode.config.inputs.map(field => [field.id, "Orbit shipped 120 items."])) });
      await vi.waitFor(async () => expect((await product.runs.get(run.id)).status).toBe("succeeded"), { timeout: 60000, interval: 250 });
      expect(JSON.stringify((await product.runs.get(run.id)).output)).toContain("120");
      console.log("WORKFLOW_LIVE_EXECUTION", JSON.stringify({ rolesVerified: third.workflowDesign!.roles.length, draftValid: product.workflows.previewImport(draft).publishable, status: "succeeded", retainedNumber: true }));
    } finally { await product.close(); }
    console.log("WORKFLOW_LIVE_RESULT", JSON.stringify({ modelId, clarified: true, roles: second.workflowDesign!.roles.length, nodes: second.workflowDesign!.draft.nodes.length, preservedRoles: true, savedByTool: true }));
  } finally { await mastra.shutdown(); }
}, 190000);
