import { expect, it, vi } from "vitest";
import type { AgentBuilderSession, AgentBuilderCatalog } from "@orbit/runtime-contracts";
import type { AgentVersion, WorkflowDraft, WorkflowRunSnapshot } from "@orbit/workflow-core";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";

/** 显式启用才请求真实供应商；验证生产进程、真实 HTTP 和临时数据库，不改用户工作区。 */
it.skipIf(!process.env.ORBIT_BUILDER_WORKFLOW_HTTP_LIVE)("真实生产 HTTP：复用固定版本，对话创建并行和条件流程，多输入运行及设计修改", async () => {
  const root = process.env.ORBIT_BUILDER_WORKFLOW_LIVE_CONNECTION_ROOT;
  if (!root) throw new Error("需要只读的现有模型连接目录。");
  const qa = await createBuilderLiveHttp(root);
  try {
    const catalog = await qa.api<AgentBuilderCatalog>("/api/agent-builder/catalog");
    const modelId = process.env.ORBIT_BUILDER_WORKFLOW_LIVE_MODEL ?? catalog.models[0]?.reference;
    if (!modelId) throw new Error("没有可用模型。");
    const versions: AgentVersion[] = [];
    for (const [name, prompt] of [["术语翻译", "将用户输入的英文翻译成简洁中文，保留 Orbit 和全部数字，不解释、不自我介绍。"], ["数字审校", "只审查输入中的数字和术语，简洁中文输出核对结果，必须保留输入中的 Orbit 和全部数字，不自我介绍。"]]) {
      const created = await qa.api<{ agent: { id: string } }>("/api/agents", { name, description: prompt, systemPrompt: prompt, skillIds: [], configuration: { modelId, allowedToolIds: [], outputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false } } });
      const published = await qa.api<{ version: AgentVersion }>(`/api/agents/${created.agent.id}/versions`, {});
      versions.push(published.version);
    }
    async function runDraft(draft: WorkflowDraft, inputs: Record<string, unknown>) {
      const started = await qa.api<WorkflowRunSnapshot>("/api/workflow-runs", { workflowId: draft.id, mode: "draft", inputs });
      let run: WorkflowRunSnapshot | undefined;
      await vi.waitFor(async () => { const response = await qa.api<WorkflowRunSnapshot>(`/api/workflow-runs/${started.id}`); run = response; expect(run.status).toBe("succeeded"); }, { timeout: 60000, interval: 300 });
      if (!JSON.stringify(run!.output).includes("Orbit")) console.log("WORKFLOW_HTTP_EMPTY_OUTPUT", JSON.stringify({ draft, output: run!.output, nodeRuns: run!.nodeRuns }));
      expect(JSON.stringify(run!.output)).toContain("Orbit"); expect(JSON.stringify(run!.output)).toContain(String(inputs.text).match(/\d+/)![0]);
      return run!;
    }
    for (const shape of ["parallel", "condition"] as const) {
      let session = await qa.api<AgentBuilderSession>("/api/agent-builder/sessions", { mode: "workflow", modelId });
      const instructions = shape === "parallel"
        ? "输入英文字符串 text。让术语翻译和数字审校两个 Agent 分别直接读取相同原文并行处理，parallel failurePolicy 为 collect，用 merge 按分支聚合，最终输出包含两个结果。"
        : "输入英文字符串 text 和布尔值 urgent。condition 的 urgent 变量明确绑定 workflow-input urgent，用 urgent === true 判断：true 仅执行术语翻译，false 仅执行数字审校，最后用 variable 节点接收实际活动路径再输出。不要读取未执行路径。";
      session = await qa.turn(session, `${instructions} 必须复用已有固定版本：术语翻译 ${versions[0]!.id}，数字审校 ${versions[1]!.id}。不要创建任何新 Agent，不改已有版本，所有问题已确定，直接保存完整流程设计。`);
      expect(session.workflowDesign?.roles).toHaveLength(2);
      expect(session.workflowDesign?.roles.every(role => Boolean(role.agentVersionId) && !role.plan)).toBe(true);
      expect(session.workflowDesign?.draft.nodes.some(node => node.type === shape)).toBe(true);
      const originalRoles = structuredClone(session.workflowDesign!.roles);
      session = await qa.turn(session, "只把流程名称改成协作验证正式版，不改角色、步骤、模型、输入映射和输出。使用工具更新，其他全部保持。");
      expect(session.workflowDesign?.roles).toEqual(originalRoles); expect(session.workflowDesign?.draft.name).toBe("协作验证正式版");
      session = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${session.id}/workflow/materialize`, { revision: session.revision });
      const draft = await qa.api<WorkflowDraft>(`/api/workflows/${session.workflowDraftId}`);
      for (const [text, urgent] of [["Orbit shipped 120 items.", true], ["Orbit shipped 37 items.", false]] as const) {
        const input = Object.fromEntries(draft.nodes.flatMap(node => node.kind === "builtin" && node.type === "start" ? node.config.inputs.map(field => [field.id, field.dataType === "boolean" ? urgent : text]) : []));
        input.text = text; const run = await runDraft(draft, input);
        const executed = Object.values(run.nodeRuns).filter(node => draft.nodes.some(definition => definition.id === node.nodeId && definition.type === "agent") && node.status === "succeeded");
        expect(executed).toHaveLength(shape === "parallel" ? 2 : 1);
        if (shape === "condition") {
          const node = draft.nodes.find(node => node.id === executed[0]!.nodeId);
          if (node?.kind !== "builtin" || node.type !== "agent") throw new Error("条件未执行 Agent");
          expect(node.config.agentVersionId).toBe(versions[urgent ? 0 : 1]!.id);
        }
      }
      console.log("WORKFLOW_HTTP_LIVE_RESULT", JSON.stringify({ shape, reused: 2, nameOnlyPreservedRoles: true, inputsVerified: 2, status: "succeeded" }));
    }
  } finally { await qa.close(); }
}, 240000);

it.skipIf(!process.env.ORBIT_BUILDER_WORKFLOW_HTTP_LIVE)("真实生产 HTTP：不同 Agent 对话创建、定向修改偏好、保存卡片和独立试跑", async () => {
  const root = process.env.ORBIT_BUILDER_WORKFLOW_LIVE_CONNECTION_ROOT;
  if (!root) throw new Error("需要只读的现有模型连接目录。");
  const qa = await createBuilderLiveHttp(root);
  try {
    const catalog = await qa.api<AgentBuilderCatalog>("/api/agent-builder/catalog");
    const modelId = process.env.ORBIT_BUILDER_WORKFLOW_LIVE_MODEL ?? catalog.models[0]?.reference;
    if (!modelId) throw new Error("没有可用模型。");
    for (const scenario of [
      { name: "真实翻译验证", task: "只做英文到中文翻译，保留 Orbit 和全部数字，不解释", input: "Orbit shipped 120 items.", marker: "译文：", number: "120" },
      { name: "真实行动项验证", task: "只从会议记录提取明确承诺的行动项和负责人，不补充未承诺事项，保留人名、产品名 Orbit 和全部数字", input: "小林承诺在12月8日完成 Orbit 文档。大家讨论了配色，但没有承诺修改。", marker: "行动项：", number: "8" },
    ]) {
      let session = await qa.api<AgentBuilderSession>("/api/agent-builder/sessions", { modelId });
      session = await qa.turn(session, `创建名称为${scenario.name}的助手。职责：${scenario.task}。偏好正式简洁中文。用当前规划模型，不绑定技能。需求已确定，使用工具更新方案，不创建卡片。`);
      expect(session.plan.name).toBe(scenario.name); expect(session.plan.systemPrompt).not.toBe(""); expect(session.plan.modelId).toBe(modelId); expect(session.plan.skillIds).toEqual([]);
      const prompt = session.plan.systemPrompt;
      session = await qa.turn(session, `只修改偏好：回答必须以“${scenario.marker}”开头，保持简洁中文。职责、名称、模型、技能都不变。使用工具更新。`);
      expect(session.plan.systemPrompt).toBe(prompt); expect(session.plan.name).toBe(scenario.name); expect(session.plan.preferences).toContain(scenario.marker);
      session = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${session.id}/apply`, { revision: session.revision });
      const cards = await qa.api<{ agents: Array<{ id: string; systemPrompt: string; configuration: { allowedToolIds: string[] } }> }>("/api/agents");
      const card = cards.agents.find(agent => agent.id === session.agentId)!;
      expect(card.systemPrompt).toContain(scenario.marker); expect(card.configuration.allowedToolIds).toEqual([]);
      const started = await qa.api<{ run: WorkflowRunSnapshot }>(`/api/agents/${session.agentId}/tests`, { inputs: { text: scenario.input } });
      let run: WorkflowRunSnapshot | undefined;
      await vi.waitFor(async () => { run = await qa.api<WorkflowRunSnapshot>(`/api/workflow-runs/${started.run.id}`); expect(run.status).toBe("succeeded"); }, { timeout: 60000, interval: 300 });
      const output = JSON.stringify(run!.output);
      expect(output).toContain(scenario.marker); expect(output).toContain("Orbit"); expect(output).toContain(scenario.number);
      console.log("AGENT_HTTP_LIVE_RESULT", JSON.stringify({ name: scenario.name, preferenceApplied: true, promptPreserved: true, outputVerified: true }));
    }
  } finally { await qa.close(); }
}, 240000);
