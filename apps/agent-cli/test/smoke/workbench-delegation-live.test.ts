import { createServer } from "node:net";
import { expect, it, vi } from "vitest";
import type { AgentBuilderSession, WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";

/** 专业配置子 Agent 经真实主助手工具委派；隔离生产进程与数据，只读已有模型配置。 */
it.skipIf(!process.env.ORBIT_WORKBENCH_DELEGATION_LIVE).each([
  { name: "主会话专业翻译", requirement: "只把英文翻译成简洁中文，保留 Orbit 和全部数字，不解释、不补充", marker: "译文：", input: "Orbit shipped 120 items.", number: "120" },
  { name: "主会话专业行动项", requirement: "只提取会议记录中已明确承诺的任务与负责人，不补充建议，保留人名 Orbit 和数字", marker: "行动项：", input: "小林承诺12月8日完成 Orbit 文档；大家讨论颜色但没有承诺调整。", number: "8" },
  { name: "发票字段提取", requirement: "从发票原文提取单号和金额，保留客户名 Orbit 与数字，使用简短单行文字", marker: "发票：", input: "客户 Orbit，金额 407 元，单号 INV-82。", number: "407" },
  { name: "客服工单分类", requirement: "分类客服工单，只用账单、配送或其他三个类别。查询扣费选择账单，保留工单里的客户名 Orbit 和工单号", marker: "分类：", input: "工单 739：Orbit 反馈一笔订单重复扣款。", number: "739" },
])("主助手真实委派：$name，偏好定向修改、保存与独立试跑", async scenario => {
  const connectionRoot = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT;
  if (!connectionRoot) throw new Error("需要已有模型连接目录。");
  const reserved = createServer(); await new Promise<void>(resolve => reserved.listen(0, "127.0.0.1", resolve));
  const address = reserved.address(); if (!address || typeof address === "string") throw new Error("port");
  const port = address.port; await new Promise<void>(resolve => reserved.close(() => resolve()));
  const qa = await createBuilderLiveHttp(connectionRoot, port, { ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${port}` });
  try {
    const catalog = await qa.api<{ models: Array<{ reference: string }> }>("/api/agent-builder/catalog");
    const modelId = process.env.ORBIT_WORKBENCH_LIVE_MODEL ?? catalog.models[0]?.reference; if (!modelId) throw new Error("model");
    async function turn(view: WorkbenchSessionView, message: string) {
      const payload = { turnId: crypto.randomUUID(), revision: view.revision, message }, path = `/api/workbench/sessions/${view.id}`;
      await qa.api(path + "/messages", payload);
      let next!: WorkbenchSessionView;
      await vi.waitFor(async () => { next = await qa.api<WorkbenchSessionView>(path); expect(next.turns.at(-1)?.status).not.toBe("running"); }, { timeout: 70000, interval: 300 });
      if (next.turns.at(-1)?.status !== "succeeded") console.log("DELEGATION_FAILURE", JSON.stringify({ error: next.turns.at(-1)?.error, operations: next.operations.map(({ tool, status, error }) => ({ tool, status, error })), tasks: next.tasks }));
      expect(next.turns.at(-1)?.status).toBe("succeeded");
      expect((await qa.api<{ replayed: boolean }>(path + "/messages", payload)).replayed).toBe(true);
      return next;
    }
    let view = await qa.api<WorkbenchSessionView>("/api/workbench/sessions", { modelId });
    view = await turn(view, `我想设计名为“${scenario.name}”的 Agent。${scenario.requirement}。运行用当前规划模型，不绑定技能。请委派配置子 Agent 完成方案，先不要创建卡片。`);
    expect(view.tasks).toHaveLength(1); expect(view.resources).toHaveLength(0);
    expect(view.operations.filter(operation => operation.tool === "design_agent")).toMatchObject([{ status: "succeeded" }]);
    const taskId = view.tasks[0]!.id, designId = view.tasks[0]!.designSessionId!;
    const first = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${designId}`);
    expect(first.plan.name).toBe(scenario.name); expect(first.profile?.skill.id).toBe("agent-authoring");
    view = await turn(view, `继续刚才的设计，只修改行为偏好：输出必须以“${scenario.marker}”开头。名称、职责、模型和技能完全保留。仍只保存方案，不创建卡片。`);
    expect(view.tasks).toHaveLength(1); expect(view.tasks[0]!.designSessionId).toBe(designId);
    const changed = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${designId}`);
    expect(changed.plan).toEqual({ ...first.plan, preferences: expect.stringContaining(scenario.marker) });
    view = await turn(view, "方案已确认，现在请将当前设计保存到真实 Agent 卡片，保留偏好和全部配置，不发布、不试跑。");
    const agentId = view.resources.find(resource => resource.type === "agent")?.id; expect(agentId).toBeDefined();
    expect(view.operations.some(operation => operation.tool === "save_agent_design" && operation.status === "succeeded")).toBe(true);
    view = await turn(view, `请独立试跑刚保存的 ${agentId}，测试输入为 ${JSON.stringify({ text: scenario.input })}，只启动一次。`);
    const runId = view.resources.find(resource => resource.type === "run")?.id; expect(runId).toBeDefined();
    let run!: WorkflowRunSnapshot;
    await vi.waitFor(async () => { run = await qa.api<WorkflowRunSnapshot>(`/api/workflow-runs/${runId}`); expect(run.status).toBe("succeeded"); }, { timeout: 60000, interval: 300 });
    const output = JSON.stringify(run.output); expect(output).toContain(scenario.marker); expect(output).toContain("Orbit"); expect(output).toContain(scenario.number);
    expect(view.tasks).toHaveLength(1); expect(view.resources.filter(resource => resource.type === "agent")).toHaveLength(1);
    console.log("WORKBENCH_DELEGATION_RESULT", JSON.stringify({ scenario: scenario.name, modelId, sameTask: true, taskId, designId, profile: changed.profile, output: run.output }));
    expect((await qa.api<{ agents: unknown[] }>("/api/agents")).agents).toHaveLength(1);
  } finally { await qa.close(); }
}, 300000);
