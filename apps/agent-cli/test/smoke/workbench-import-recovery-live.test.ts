import { cp, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { AgentBuilderCatalog, AgentBuilderSession, WorkbenchAttachment, WorkbenchSessionView } from "@orbit/runtime-contracts";
import { DEFAULT_AGENT_CONFIGURATION, getBuiltinNodeDefinition, type WorkflowDraft, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { builderWorkflowFixture } from "../fixtures/builder-workflow-design.js";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";

it.skipIf(!process.env.ORBIT_WORKBENCH_IMPORT_RECOVERY_LIVE)("真实主对话：导入缺失角色、独立试跑后原地绑定，等待审批重启并续跑或取消", async () => {
  const source = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT;
  if (!source) throw new Error("需要显式指定模型连接目录。");
  const root = await mkdtemp(join(tmpdir(), "orbit-import-recovery-live-"));
  let qa: Awaited<ReturnType<typeof createBuilderLiveHttp>> | undefined;
  try {
    await cp(source, root, { recursive: true });
    const socket = createServer();
    await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
    const address = socket.address();
    await new Promise<void>(resolve => socket.close(() => resolve()));
    if (!address || typeof address === "string") throw new Error("没有可用的隔离测试端口。");
    qa = await createBuilderLiveHttp(root, address.port, { MODEL_CODING: "", ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${address.port}` });
    const { api } = qa;
    const catalog = await api<AgentBuilderCatalog>("/api/agent-builder/catalog");
    const modelId = process.env.ORBIT_WORKBENCH_LIVE_MODEL ?? catalog.defaultModel ?? catalog.models[0]!.reference;
    let view = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId });
    const path = `/api/workbench/sessions/${view.id}`;
    async function turn(message: string, tool: string, expectedStatus = "succeeded") {
      const payload = { turnId: crypto.randomUUID(), revision: view.revision, message };
      await api(path + "/messages", payload);
      await vi.waitFor(async () => {
        view = await api<WorkbenchSessionView>(path);
        expect(view.turns.at(-1)).toMatchObject({ id: payload.turnId, status: expect.not.stringMatching(/^running$/) });
      }, { timeout: 90000, interval: 300 });
      const current = view.turns.at(-1)!;
      const operations = view.operations.filter(operation => operation.turnId === current.id);
      console.log("IMPORT_RECOVERY_TURN", JSON.stringify({ tool, status: current.status, context: current.contextSnapshot, memoryChars: view.memory?.summary.length, operations: operations.map(({ tool, status, error }) => ({ tool, status, error })) }));
      if (expectedStatus === "succeeded") expect(current.status, JSON.stringify(current.error)).toBe("succeeded");
      const operation = operations.find(item => item.tool === tool);
      expect(operation, JSON.stringify({ error: current.error, reply: current.reply })).toMatchObject({ status: expectedStatus });
      expect((await api<{ replayed: boolean }>(path + "/messages", payload)).replayed).toBe(true);
      return operation!;
    }

    const base = builderWorkflowFixture(modelId).draft;
    const [start, translate, , end] = base.nodes;
    if (translate?.kind !== "builtin" || translate.type !== "agent" || end?.kind !== "builtin" || end.type !== "end") throw new Error("缺少验收节点。");
    const approval = getBuiltinNodeDefinition("human-approval");
    const approvalConfig = { ...approval.createDefaultConfig(), displayFields: [{ id: "translated", label: "待复核译文", value: { kind: "variable" as const, ref: { scope: "node-output" as const, nodeId: "translate", portId: "result", path: ["text"] } } }] };
    const file: WorkflowDraft = { ...base, name: "出货通知翻译审批", nodes: [start!,
      { ...translate, label: "术语翻译", config: { ...translate.config, agentProfileId: "retired-profile", agentVersionId: "retired-version", outputSchema: DEFAULT_AGENT_CONFIGURATION.outputSchema } },
      { kind: "builtin", id: "approval", type: "human-approval", version: approval.version, label: "译文人工审批", position: { x: 0, y: 320 }, config: approvalConfig, ports: approval.createPorts(approvalConfig) },
      { ...end, config: { outputs: [{ id: "text", name: "译文", value: { scope: "node-output", nodeId: "translate", portId: "result", path: ["text"] } }] } },
    ], edges: [base.edges[0]!,
      { id: "translate-approval", source: { nodeId: "translate", portId: "result" }, target: { nodeId: "approval", portId: "in" } },
      { id: "approval-end", source: { nodeId: "approval", portId: "approved" }, target: { nodeId: "end", portId: "in" } },
    ] };
    const attachment = await api<WorkbenchAttachment>(path + "/attachments", { name: "shipping-approval.json", kind: "workflow", package: file });
    const preview = await turn(`请预览我刚上传的 Workflow 附件 ${attachment.id}，告诉我哪个固定 Agent 版本不可用。先只预览。`, "get_workflow_attachment");
    expect(preview.result).toMatchObject({ nodeCount: 4, edgeCount: 3, publishable: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "agent.version-missing" })]) });
    const imported = await turn(`我确认把附件 ${attachment.id} 导入成待修复草稿。先导入，暂时不运行。`, "import_workflow_attachment");
    const id = imported.resources.find(resource => resource.type === "workflow")!.id;
    const draftPath = `/api/workflows/${id}`;
    const original = await api<WorkflowDraft>(draftPath);
    expect(original).toMatchObject({ nodes: file.nodes, edges: file.edges, revision: 0 });

    const translator = "职责是将英文出货通知译成简洁中文。保留 Orbit 和全部数字，译文以‘译文：’开头，不添加解释。";
    await turn(`导入的流程缺一张术语翻译卡片。请用配置子 Agent 设计一个叫「出货术语翻译」的 Agent。${translator} 使用当前模型，不绑定技能。先只保存配置方案，等我确认再生成卡片。`, "design_agent");
    const task = view.tasks.find(item => item.kind === "agent-design")!;
    const configured = await api<AgentBuilderSession>(`/api/agent-builder/sessions/${task.designSessionId}`);
    expect(JSON.stringify(configured.plan)).toContain("译文：");
    const saved = await turn(`确认任务 ${task.id} 的配置。请读取最新修订并保存为 Agent 卡片，保留翻译职责；先不试跑或发布。`, "save_agent_design");
    const agent = saved.resources.find(resource => resource.type === "agent")!;
    const tested = await turn(`请读取 Agent ${agent.id} 的最新草稿并独立试跑一次，输入为 {"text":"Orbit shipped 120 items."}。先给我实际试跑记录。`, "test_agent");
    const testId = tested.resources.find(resource => resource.type === "run")!.id;
    async function runAt(runId: string, status: WorkflowRunSnapshot["status"]) {
      return vi.waitFor(async () => {
        const run = await api<WorkflowRunSnapshot>(`/api/workflow-runs/${runId}`);
        expect(run.status, JSON.stringify(run.error)).toBe(status);
        return run;
      }, { timeout: 90000, interval: 300 });
    }
    const testRun = await runAt(testId, "succeeded");
    expect(JSON.stringify(testRun.output)).toMatch(/译文：.*Orbit.*120/);
    const published = await turn(`独立试跑结果符合要求。请读取 ${agent.id} 最新配置并发布这一份固定 Agent 版本，发布说明为「独立试跑已确认」。暂不改工作流。`, "publish_agent_version");
    const versionId = published.resources.find(resource => resource.type === "agent")!.versionId!;
    await turn(`请把工作流草稿 ${id} 的术语翻译节点（translate）换成刚发布的版本 ${versionId}。我确认独立试跑 ${testId} 已通过。先读最新草稿，使用 bind_workflow_draft_agent 保存到原草稿，保留人工审批和其他设置。`, "bind_workflow_draft_agent");
    const bound = await api<WorkflowDraft>(draftPath);
    expect(bound).toMatchObject({ id, revision: 1, edges: original.edges });
    expect(bound.nodes).toEqual(original.nodes.map(node => node.kind === "builtin" && node.type === "agent" ? { ...node, config: { ...node.config, agentProfileId: agent.id, agentVersionId: versionId } } : node));

    const manual = await api<WorkflowDraft>(draftPath, { expectedRevision: bound.revision, draft: { ...bound, name: "出货通知翻译审批 · 人工校对" } }, "PUT");
    expect(manual.revision).toBe(2);
    const rejected = await turn(`请读取工作流 ${id} 最新修订后试跑一次，我的 text 输入填数字 120，用于验证类型错误。保留这个数字输入，不要自行转成字符串。`, "run_workflow", "failed");
    expect(rejected).toMatchObject({ error: { code: "WORKBENCH_WORKFLOW_INPUT_INVALID" }, resources: [] });
    const launched = await turn(`请读取工作流 ${id} 最新修订并运行一次，输入是 {"text":"Orbit shipped 37 items."}。到了人工审批就停下来等我。`, "run_workflow");
    const runId = launched.resources.find(resource => resource.type === "run")!.id;
    const before = await runAt(runId, "waiting");
    expect(before.waiting).toMatchObject({ nodeId: "approval" });
    expect(before.nodeRuns.translate).toMatchObject({ status: "succeeded", attempt: 1 });
    expect(before.nodeRuns.end).toMatchObject({ status: "pending", attempt: 0 });
    await qa.restartAgent();
    expect(await runAt(runId, "waiting")).toMatchObject({ id: runId, nativeRunId: before.nativeRunId, waiting: before.waiting, childRuns: before.childRuns });
    expect((await api<WorkbenchSessionView>(path)).resources).toEqual(view.resources);
    const decision = { interruptId: before.waiting!.waiting!.interruptId, action: "approve", data: {}, idempotencyKey: crypto.randomUUID() };
    await api(`/api/workflow-runs/${runId}/resume`, decision);
    expect(await api(`/api/workflow-runs/${runId}/resume`, decision)).toMatchObject({ id: runId });
    const resumed = await runAt(runId, "succeeded");
    expect(resumed.nodeRuns.translate).toEqual(before.nodeRuns.translate);
    expect(resumed.output?.text).toMatch(/译文：.*Orbit.*37/);
    await turn(`请读取运行 ${runId} 的真实状态和最终译文，只查询。`, "get_run");

    const second = await turn(`读取 ${id} 最新工作流并只运行一次，输入 {"text":"Orbit shipped 58 items."}。保留人工审批。`, "run_workflow");
    const cancelledId = second.resources.find(resource => resource.type === "run")!.id;
    await runAt(cancelledId, "waiting");
    await turn(`请取消仍在等待审批的运行 ${cancelledId}，保留草稿和已有译文，不要审批。`, "cancel_run");
    const cancelled = await runAt(cancelledId, "cancelled");
    expect(cancelled.nodeRuns.end).toMatchObject({ status: "cancelled", attempt: 0 });
    expect(cancelled.nodeRuns.end?.startedAt).toBeUndefined();
    expect(await api<WorkflowDraft[]>("/api/workflows")).toEqual([manual]);
    console.log("IMPORT_RECOVERY_VERIFIED", JSON.stringify({ modelId, workflowId: id, versionId, revision: manual.revision, approvedRunId: runId, cancelledRunId: cancelledId, output: resumed.output }));
  } finally {
    try { await qa?.close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  }
}, 600_000);
