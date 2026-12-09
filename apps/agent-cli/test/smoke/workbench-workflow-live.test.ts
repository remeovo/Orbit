import { createServer } from "node:net";
import { expect, it, vi } from "vitest";
import type { AgentBuilderSession, WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { AgentVersion, WorkflowDraft, WorkflowRunSnapshot } from "@orbit/workflow-core";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";

const shapes = (["serial", "condition", "parallel"] as const).filter(shape =>
  !process.env.ORBIT_WORKBENCH_WORKFLOW_SHAPE || process.env.ORBIT_WORKBENCH_WORKFLOW_SHAPE === shape,
);
it.skipIf(!process.env.ORBIT_WORKBENCH_WORKFLOW_LIVE).each(shapes)("云端主助手：复用版本设计 %s、生成草稿与多输入实际运行", async shape => {
  const root = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT, modelId = process.env.ORBIT_WORKBENCH_LIVE_MODEL;
  if (!root || !modelId) throw new Error("需要显式模型和只读连接目录。");
  const socket = createServer(); await new Promise<void>(r => socket.listen(0, "127.0.0.1", r)); const address = socket.address(); if (!address || typeof address === "string") throw new Error("port"); const port = address.port; await new Promise<void>(r => socket.close(() => r()));
  const qa = await createBuilderLiveHttp(root, port, { ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${port}` });
  const turn = async (view: WorkbenchSessionView, message: string) => {
    const path = `/api/workbench/sessions/${view.id}`, payload = { turnId: crypto.randomUUID(), revision: view.revision, message };
    await qa.api(path + "/messages", payload); let next!: WorkbenchSessionView;
    await vi.waitFor(async () => { next = await qa.api(path); expect(next.turns.at(-1)?.status).not.toBe("running"); }, { timeout: 70000, interval: 300 });
    if (next.turns.at(-1)?.status !== "succeeded") console.log("WORKFLOW_MAIN_FAILURE", JSON.stringify({ turn: next.turns.at(-1), operations: next.operations.map(({ tool, status, error, arguments: args }) => ({ tool, status, error, arguments: args })) }));
    expect(next.turns.at(-1)?.status).toBe("succeeded"); expect((await qa.api<{ replayed: boolean }>(path + "/messages", payload)).replayed).toBe(true);
    return next;
  };
  try {
    const versions: AgentVersion[] = [];
    for (const [name, prompt] of [["QA术语翻译", "仅把英文翻成简洁中文，保留 Orbit 和全部数字，不自我介绍。"], ["QA数字审校", "只简洁核对输入的术语和数字，必须原样保留 Orbit 和所有数字，不自我介绍。"]]) {
      const { agent } = await qa.api<{ agent: { id: string } }>("/api/agents", { name, description: prompt, systemPrompt: prompt, configuration: { modelId } });
      versions.push((await qa.api<{ version: AgentVersion }>(`/api/agents/${agent.id}/versions`, {})).version);
    }
    let view = await qa.api<WorkbenchSessionView>("/api/workbench/sessions", { modelId });
    const requirement = shape === "serial" ? "输入字符串 text，术语翻译先处理原文，数字审校再读取翻译结果，最后输出审校结果。" : shape === "parallel" ? "输入字符串 text，两名角色分别读取相同原文，parallel 的 failurePolicy 为 collect，merge 按分支聚合两个结果后输出。" : "输入字符串 text 和布尔 urgent；condition 的 urgent 绑定 workflow-input urgent，表达式 urgent === true，true 只执行术语翻译，false 只执行数字审校；用 variable 汇合活动路径，end 不引用未执行路径。";
    view = await turn(view, `请委派流程子 Agent 设计${shape}流程。${requirement}复用固定版本：术语翻译 ${versions[0]!.id}；数字审校 ${versions[1]!.id}。不创建新 Agent。所有需求已确定，先只保存设计方案，不生成草稿不运行。`);
    expect(view.tasks).toHaveLength(1); const task = view.tasks[0]!; expect(task.kind).toBe("workflow-design");
    const design = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${task.designSessionId}`);
    expect(design.workflowDesign?.roles.every(role => role.agentVersionId && !role.plan)).toBe(true);
    if (shape !== "serial") expect(design.workflowDesign?.draft.nodes.some(node => node.type === shape)).toBe(true);
    view = await turn(view, `确认流程任务 ${task.id} 的设计，请生成可编辑 Workflow 草稿，保留固定角色、图和映射，不发布不运行。`);
    const workflowId = view.resources.find(r => r.type === "workflow")?.id; expect(workflowId).toBeDefined();
    const draft = await qa.api<WorkflowDraft>(`/api/workflows/${workflowId}`);
    for (const [text, urgent] of [["Orbit shipped 120 items.", true], ["Orbit shipped 37 items.", false]] as const) {
      const before = view.resources.filter(r => r.type === "run").map(r => r.id);
      view = await turn(view, `请读取并试跑刚保存的工作流 ${workflowId}，公开输入 ${JSON.stringify(shape === "condition" ? { text, urgent } : { text })}，只启动一次，不修改流程。`);
      const runId = view.resources.find(r => r.type === "run" && !before.includes(r.id))?.id; expect(runId, JSON.stringify({ reply: view.turns.at(-1)?.reply, operations: view.operations.filter(op => op.turnId === view.turns.at(-1)?.id).map(({ tool, status, error, arguments: args }) => ({ tool, status, error, arguments: args })) })).toBeDefined();
      let run!: WorkflowRunSnapshot;
      await vi.waitFor(async () => { run = await qa.api(`/api/workflow-runs/${runId}`); expect(run.status).toBe("succeeded"); }, { timeout: 60000, interval: 300 });
      const output = JSON.stringify(run.output); expect(output).toContain("Orbit"); expect(output).toContain(urgent ? "120" : "37");
      const agents = Object.values(run.nodeRuns).filter(n => draft.nodes.some(d => d.type === "agent" && d.id === n.nodeId) && n.status === "succeeded");
      expect(agents).toHaveLength(shape === "condition" ? 1 : 2);
      if (shape === "condition") { const node = draft.nodes.find(n => n.id === agents[0]!.nodeId); if (node?.kind !== "builtin" || node.type !== "agent") throw new Error("agent"); expect(node.config.agentVersionId).toBe(versions[urgent ? 0 : 1]!.id); }
      console.log("WORKFLOW_MAIN_LIVE_RESULT", JSON.stringify({ shape, input: { text, urgent }, output: run.output, executedAgents: agents.length }));
    }
    expect((await qa.api<{ agents: unknown[] }>("/api/agents")).agents).toHaveLength(2);
  } finally { await qa.close(); }
}, 700000);

it.skipIf(!process.env.ORBIT_WORKBENCH_WORKFLOW_MISSING_LIVE)("云端主助手：流程提出缺角色，委派配置任务、保存、试跑、固定绑定再生成工作流", async () => {
  const root = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT, modelId = process.env.ORBIT_WORKBENCH_LIVE_MODEL;
  if (!root || !modelId) throw new Error("需要显式模型和连接目录。");
  const socket = createServer(); await new Promise<void>(r => socket.listen(0, "127.0.0.1", r)); const a = socket.address(); if (!a || typeof a === "string") throw new Error("port"); const port = a.port; await new Promise<void>(r => socket.close(() => r()));
  const qa = await createBuilderLiveHttp(root, port, { ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${port}` });
  try {
    let view = await qa.api<WorkbenchSessionView>("/api/workbench/sessions", { modelId });
    async function turn(message: string) {
      const path = `/api/workbench/sessions/${view.id}`, payload = { turnId: crypto.randomUUID(), revision: view.revision, message };
      await qa.api(path + "/messages", payload);
      await vi.waitFor(async () => { view = await qa.api(path); expect(view.turns.at(-1)?.status).not.toBe("running"); }, { timeout: 70000, interval: 300 });
      if (view.turns.at(-1)?.status !== "succeeded") console.log("MISSING_ROLE_FAILURE", JSON.stringify({ turn: view.turns.at(-1), operations: view.operations.map(({ tool, status, error, arguments: args }) => ({ tool, status, error, arguments: args })) }));
      expect(view.turns.at(-1)?.status).toBe("succeeded"); expect((await qa.api<{ replayed: boolean }>(path + "/messages", payload)).replayed).toBe(true);
    }
    await turn("请委派流程子 Agent 设计最简单的英文翻译 Workflow：公开输入 text 字符串，只有一个 Agent 将英文翻成简洁中文，保留 Orbit 和所有数字，输出以‘译文：’开头。用当前模型，不绑定技能。现在目录没有任何 Agent，设计一个 translator 角色和独立 testInputs {text:'Orbit shipped 120 items.'}，流程 start → agent → end。只先设计流程，不补角色、不创建卡片、不试跑、不生成工作流草稿。所有需求已明确，没有未确认问题。");
    expect(view.tasks).toHaveLength(1); const workflow = view.tasks[0]!;
    let design = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${workflow.designSessionId}`);
    expect(design.workflowDesign?.roles).toHaveLength(1); const role = design.workflowDesign!.roles[0]!; expect(role.plan).toBeDefined();
    await turn(`我同意补齐流程任务 ${workflow.id} 的角色 ${role.id}。请通过 design_agent 并带 workflowTaskId/roleId，委派独立配置子 Agent 按已确定的角色需求设计。保留‘译文：’前缀、Orbit 和数字，先只保存方案不创建卡片，不试跑。`);
    expect(view.tasks).toHaveLength(2); const child = view.tasks.find(task => task.kind === "agent-design")!;
    expect(child.parentTaskId).toBe(workflow.id); expect(child.roleId).toBe(role.id);
    const configured = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${child.designSessionId}`);
    expect(JSON.stringify(configured.plan)).toContain("译文：");
    await turn(`确认配置任务 ${child.id}，请读取最新设计 revision 并保存到真实 Agent 卡片；保留全部职责偏好，不试跑、不发布。`);
    const agentId = view.resources.find(resource => resource.type === "agent")?.id; expect(agentId).toBeDefined();
    await turn(`请读取 Agent ${agentId} 最新草稿，然后仅独立试跑，输入必须原样为 ${JSON.stringify(role.testInputs)}，只启动一次。`);
    const runId = view.resources.find(resource => resource.type === "run")?.id; expect(runId).toBeDefined();
    let run!: WorkflowRunSnapshot;
    await vi.waitFor(async () => { run = await qa.api(`/api/workflow-runs/${runId}`); expect(run.status).toBe("succeeded"); }, { timeout: 60000, interval: 300 });
    expect(JSON.stringify(run.output)).toContain("译文：");
    await turn(`独立结果已确认符合要求，请核对真实 run ${runId}，读取流程任务 ${workflow.id} 最新 revision，用 bind_workflow_role 将配置任务 ${child.id} 绑定到角色 ${role.id}。保持图和其他配置，不生成草稿不运行。`);
    design = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${workflow.designSessionId}`);
    expect(design.workflowDesign?.roles[0]?.agentVersionId).toBeDefined(); expect(design.workflowDesign?.roles[0]?.plan).toBeUndefined();
    await turn(`角色已经确认，保存流程任务 ${workflow.id} 为可编辑 Workflow 草稿，不发布不运行。`);
    const workflowId = view.resources.find(resource => resource.type === "workflow")?.id; expect(workflowId).toBeDefined();
    await turn(`请读取工作流 ${workflowId} 最新修订并运行一次，公开输入为 {"text":"Orbit shipped 37 items."}，不要修改图或卡片。`);
    const flowRun = view.resources.find(resource => resource.type === "run" && resource.id !== runId)?.id; expect(flowRun).toBeDefined();
    await vi.waitFor(async () => { run = await qa.api(`/api/workflow-runs/${flowRun}`); expect(run.status).toBe("succeeded"); }, { timeout: 60000, interval: 300 });
    const output = JSON.stringify(run.output); for (const value of ["译文：", "Orbit", "37"]) expect(output).toContain(value);
    expect((await qa.api<{ agents: unknown[] }>("/api/agents")).agents).toHaveLength(1);
    console.log("WORKFLOW_MISSING_ROLE_LIVE_RESULT", JSON.stringify({ modelId, workflowTaskId: workflow.id, agentTaskId: child.id, agentId, versionId: design.workflowDesign?.roles[0]?.agentVersionId, output: run.output }));
  } finally { await qa.close(); }
}, 600000);
