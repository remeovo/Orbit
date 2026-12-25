import { createContentHash } from "@orbit/workflow-core";
import { expect, it, vi } from "vitest";
import { createWorkbenchProduct } from "../fixtures/workbench-product.js";
import { builderWorkflowFixture } from "../fixtures/builder-workflow-design.js";
for (const shape of ["serial", "parallel", "condition"] as const) it(`${shape}：主任务补角色 → 精确配置独立试跑 → 固定版本绑定 → 保存并实际运行`, async () => {
  const qa = await createWorkbenchProduct();
  try {
    const scope = qa.begin("创建并验证流程角色，再保存流程并测试");
    const task = qa.state.createTask(qa.session.id, scope.turnId, { id: "workflow", kind: "workflow-design", goal: shape });
    let design = await qa.builder.create({ mode: "workflow", modelId: "qa" }, "design-workflow");
    qa.state.attachDesign(qa.session.id, scope.turnId, task.id, design.id);
    design = await qa.workflow.update(design.id, design.revision, builderWorkflowFixture("qa", shape));
    qa.state.updateTask(qa.session.id, scope.turnId, task.id, { status: "awaiting_user", question: "确认补齐角色" });
    const pending = await qa.call(scope.token, "save_workflow_design", { taskId: task.id, revision: design.revision });
    expect(pending).toMatchObject({ status: "failed", error: { code: "WORKBENCH_DESIGN_PENDING" } });
    for (const role of design.workflowDesign!.roles) {
      const child = qa.state.createTask(qa.session.id, scope.turnId, { id: role.id, kind: "agent-design", goal: role.purpose, parentTaskId: task.id, roleId: role.id, roleDesignHash: await createContentHash({ plan: role.plan, testInputs: role.testInputs }) });
      let configured = await qa.builder.create({ modelId: "qa" }, `design-${role.id}`);
      qa.state.attachDesign(qa.session.id, scope.turnId, child.id, configured.id);
      configured = await qa.builder.updatePlan(configured.id, configured.revision, role.plan!);
      qa.state.updateTask(qa.session.id, scope.turnId, child.id, { status: "awaiting_user", question: "确认配置" });
      const save = await qa.call(scope.token, "save_agent_design", { taskId: child.id, revision: configured.revision }); expect(save.status).toBe("succeeded");
      const agent = save.resources[0]!;
      const test = await qa.call(scope.token, "test_agent", { agentId: agent.id, revision: agent.revision, inputs: role.testInputs! }); expect(test.status).toBe("succeeded");
      const runId = test.resources[0]!.id;
      await vi.waitFor(async () => expect((await qa.runs.get(runId)).status).toBe("succeeded"), { timeout: 8000 });
      const bound = await qa.call(scope.token, "bind_workflow_role", { taskId: task.id, revision: design.revision, roleId: role.id, agentTaskId: child.id, runId });
      expect(bound.status, JSON.stringify(bound.error)).toBe("succeeded"); design = await qa.builder.get(design.id);
    }
    expect(design.workflowDesign!.roles.every(role => role.agentVersionId && !role.plan)).toBe(true);
    const saved = await qa.call(scope.token, "save_workflow_design", { taskId: task.id, revision: design.revision }); expect(saved.status).toBe("succeeded");
    const draft = qa.workflows.getDraft(saved.resources[0]!.id);
    const text = "Orbit shipped 120 items." + (shape === "serial" ? "出货".repeat(1200) : "");
    const run = await qa.call(scope.token, "run_workflow", { workflowId: draft.id, revision: draft.revision, inputs: { text } }); expect(run.status).toBe("succeeded");
    const runId = run.resources.find(r => r.type === "run")!.id;
    await vi.waitFor(async () => expect((await qa.runs.get(runId)).status).toBe("succeeded"), { timeout: 10000 });
    expect(JSON.stringify((await qa.runs.get(runId)).output)).toContain("Orbit");
    expect((await qa.call(scope.token, "get_run", { runId })).status).toBe("succeeded");
    const inspected = await qa.call(scope.token, "get_run", { runId, nodeId: "translate" });
    expect(inspected).toMatchObject({ status: "succeeded", resources: [], result: { run: { revision: draft.revision, node: {
      nodeId: "translate", status: "succeeded", outputRecorded: true, output: { result: { text: expect.stringContaining("Orbit") } },
      ...(shape === "serial" ? { inputPreview: JSON.stringify({ text }).slice(0, 2000), inputTruncated: true } : { input: { text } }),
    } } } });
    if (shape === "serial") expect(inspected.result).not.toHaveProperty("run.node.input");
    expect(await qa.call(scope.token, "get_run", { runId, nodeId: "unknown" })).toMatchObject({ status: "failed", error: { code: "WORKBENCH_NOT_FOUND" } });
    const foreign = qa.state.create({ modelId: "qa" });
    qa.state.begin(foreign.id, { turnId: "foreign-inspection", revision: 0, message: "查询他人的运行" });
    const unauthorized = qa.grants.open(foreign.id, "foreign-inspection");
    expect(await qa.call(unauthorized.token, "get_run", { runId, nodeId: "translate" })).toMatchObject({ status: "failed", error: { code: "WORKBENCH_FORBIDDEN" } });
    expect(await qa.call(unauthorized.token, "run_workflow", { sourceRunId: runId })).toMatchObject({ status: "failed", resources: [], error: { code: "WORKBENCH_FORBIDDEN" } });
    qa.grants.close(unauthorized.token);
    expect(qa.versions.list()).toHaveLength(2); expect(await qa.agents.listAgents()).toHaveLength(2);
    qa.state.complete(qa.session.id, scope.turnId, { reply: "流程验证完成" });
    qa.grants.close(scope.token);
    const modified = qa.workflows.saveDraft(draft.id, { expectedRevision: draft.revision, draft: { ...draft, name: "人工画布名称" } });
    const next = qa.begin("继续原流程设计");
    const conflict = await qa.call(next.token, "design_workflow", { taskId: task.id, message: "仅改名称" });
    expect(conflict).toMatchObject({ status: "failed", error: { code: "WORKBENCH_CONFLICT" } });
    expect(qa.workflows.getDraft(draft.id)).toEqual(modified);
    const staleRun = await qa.call(next.token, "run_workflow", { workflowId: draft.id, revision: draft.revision, inputs: { text: "stale" } }); expect(staleRun.status).toBe("failed");
    expect((await qa.call(next.token, "get_workflow", { workflowId: draft.id })).result).toMatchObject({ workflow: { revision: modified.revision, name: "人工画布名称" } });
    if (shape === "serial") {
      const replayArgs = { workflowId: draft.id, revision: modified.revision, sourceRunId: runId };
      const otherDraft = qa.workflows.createDraft({ ...modified, id: "other-draft" });
      expect(await qa.call(next.token, "run_workflow", { ...replayArgs, workflowId: otherDraft.id, revision: otherDraft.revision })).toMatchObject({
        status: "failed", resources: [], error: { code: "WORKBENCH_WORKFLOW_INPUT_INVALID" },
      });
      expect(await qa.call(next.token, "run_workflow", { ...replayArgs, revision: draft.revision })).toMatchObject({
        status: "failed", resources: [], error: { code: "WORKBENCH_CONFLICT" },
      });
      const replay = await qa.call(next.token, "run_workflow", replayArgs);
      expect(replay).toMatchObject({ status: "succeeded", result: { sourceRunId: runId, revision: modified.revision } });
      const replayId = replay.resources.find(resource => resource.type === "run")!.id;
      expect(replayId).not.toBe(runId);
      await vi.waitFor(async () => expect(await qa.runs.get(replayId)).toMatchObject({ status: "succeeded", inputs: { text } }), { timeout: 10000 });
      expect(qa.runs.definition(replayId)).toMatchObject({ revision: modified.revision, name: modified.name });

    }
  } finally { await qa.close(); }
}, 30000);

it("角色绑定拒绝跨会话、错任务、失败运行、过期配置和不同测试输入；失败不生成版本或流程", async () => {
  const qa = await createWorkbenchProduct();
  try {
    const parent = qa.begin("补齐角色并测试"), task = qa.state.createTask(qa.session.id, parent.turnId, { id: "workflow", kind: "workflow-design", goal: "翻译" });
    let design = await qa.builder.create({ modelId: "qa", mode: "workflow" }, "flow-design"); qa.state.attachDesign(qa.session.id, parent.turnId, task.id, design.id);
    design = await qa.workflow.update(design.id, design.revision, builderWorkflowFixture("qa"));
    qa.state.updateTask(qa.session.id, parent.turnId, task.id, { status: "awaiting_user", question: "补角色" });
    const role = design.workflowDesign!.roles[0]!;
    qa.state.createTask(qa.session.id, parent.turnId, { id: "child", kind: "agent-design", goal: role.purpose, parentTaskId: task.id, roleId: role.id, roleDesignHash: await createContentHash({ plan: role.plan, testInputs: role.testInputs }) });
    let child = await qa.builder.create({ modelId: "qa" }, "child-design"); qa.state.attachDesign(qa.session.id, parent.turnId, "child", child.id);
    child = await qa.builder.updatePlan(child.id, child.revision, role.plan!);
    qa.state.updateTask(qa.session.id, parent.turnId, "child", { status: "awaiting_user", question: "确认" });
    const saved = await qa.call(parent.token, "save_agent_design", { taskId: "child", revision: child.revision }); const card = saved.resources[0]!;
    const test = await qa.call(parent.token, "test_agent", { agentId: card.id, revision: card.revision, inputs: { text: "different input" } }); const runId = test.resources[0]!.id;
    await vi.waitFor(async () => expect((await qa.runs.get(runId)).status).toBe("succeeded"));
    const args = { taskId: "workflow", revision: design.revision, roleId: role.id, agentTaskId: "child", runId };
    expect((await qa.call(parent.token, "bind_workflow_role", args)).status).toBe("failed");
    expect((await qa.call(parent.token, "bind_workflow_role", { ...args, runId: "foreign-run" })).status).toBe("failed");
    expect((await qa.call(parent.token, "bind_workflow_role", { ...args, agentTaskId: "other-task" })).status).toBe("failed");
    qa.state.complete(qa.session.id, parent.turnId, { reply: "测试输入不一致" }); qa.grants.close(parent.token);
    const next = qa.begin("继续独立测试");
    const tested = await qa.call(next.token, "test_agent", { agentId: card.id, revision: card.revision, inputs: role.testInputs! }); const validRun = tested.resources[0]!.id;
    await vi.waitFor(async () => expect((await qa.runs.get(validRun)).status).toBe("succeeded"));
    const originalDesign = structuredClone(design.workflowDesign!);
    const changedDesign = structuredClone(originalDesign); changedDesign.roles[0]!.plan!.preferences = "流程新需求只用英文";
    design = await qa.workflow.update(design.id, design.revision, changedDesign);
    const changedRole = await qa.call(next.token, "bind_workflow_role", { ...args, revision: design.revision, runId: validRun });
    expect(changedRole).toMatchObject({ status: "failed", error: { code: "WORKBENCH_CONFLICT" } });
    design = await qa.workflow.update(design.id, design.revision, originalDesign); args.revision = design.revision;
    await qa.agents.updateAgent(card.id, { revision: card.revision, systemPrompt: "人工已经改职责" });
    expect((await qa.call(next.token, "bind_workflow_role", { ...args, runId: validRun })).status).toBe("failed");
    const other = qa.state.create({ modelId: "qa" }); qa.state.begin(other.id, { turnId: "one", revision: 0, message: "尝试绑定其他会话" });
    const foreign = qa.grants.open(other.id, "one");
    expect((await qa.call(foreign.token, "get_workflow_design", { taskId: task.id })).status).toBe("failed");
    expect((await qa.call(foreign.token, "cancel_run", { runId: validRun })).status).toBe("failed");
    expect(qa.versions.list()).toHaveLength(0); expect(qa.workflows.listDrafts()).toHaveLength(0);
    expect((await qa.builder.get(design.id)).workflowDesign).toEqual(design.workflowDesign);
  } finally { await qa.close(); }
}, 20000);
it("主助手取消实际活动流程，传播到 Mastra 并保留原草稿和已完成角色", async () => {
  const qa = await createWorkbenchProduct();
  try {
    const scope = qa.begin("运行并取消流程");
    const design = builderWorkflowFixture("qa");
    for (const role of design.roles) {
      const card = await qa.agents.createAgent({ name: role.plan!.name, systemPrompt: role.plan!.systemPrompt, configuration: { modelId: "qa" } });
      const version = await qa.versions.publish(card.id, {}); role.agentVersionId = version.id; delete role.plan; delete role.testInputs;
    }
    let session = await qa.builder.create({ modelId: "qa", mode: "workflow" }); session = await qa.workflow.update(session.id, session.revision, design); session = await qa.workflow.materialize(session.id, session.revision);
    const draft = qa.workflows.getDraft(session.workflowDraftId!);
    qa.provider.state.hold = true;
    const started = await qa.call(scope.token, "run_workflow", { workflowId: draft.id, revision: draft.revision, inputs: { text: "Orbit 120" } });
    const runId = started.resources.find(resource => resource.type === "run")!.id;
    await vi.waitFor(() => expect(qa.provider.requests.length).toBeGreaterThan(0));
    const cancelled = await qa.call(scope.token, "cancel_run", { runId }); expect(cancelled.status).toBe("succeeded");
    await vi.waitFor(async () => expect((await qa.runs.get(runId)).status).toBe("cancelled"));
    expect(qa.workflows.getDraft(draft.id)).toEqual(draft); expect(qa.versions.list()).toHaveLength(2);
  } finally { await qa.close(); }
}, 15000);

it("导入草稿仅绑定当前会话已试跑的精确版本，保留节点配置、连线和最新修订", async () => {
  const qa = await createWorkbenchProduct();
  try {
    const source = builderWorkflowFixture("qa").draft;
    const agent = await qa.agents.createAgent({ name: "替换译者", systemPrompt: "翻译出货通知", configuration: { modelId: "qa" } });
    const version = await qa.versions.publish(agent.id, {});
    const uploaded = { ...source, nodes: source.nodes.map(node => node.kind === "builtin" && node.type === "agent"
      ? { ...node, config: { ...node.config, agentVersionId: "missing", outputSchema: version.outputSchema } } : node) };
    const attachment = await qa.attachments.upload(qa.session.id, { kind: "workflow", name: "import.json", package: uploaded });
    const scope = qa.begin("导入并试跑替换译者");
    const imported = await qa.call(scope.token, "import_workflow_attachment", { attachmentId: attachment.id });
    const workflowId = imported.resources[0]!.id;
    const test = await qa.call(scope.token, "test_agent", { agentId: agent.id, revision: agent.revision, inputs: { text: "Orbit shipped 120 items." } });
    const runId = test.resources[0]!.id;
    await vi.waitFor(async () => expect((await qa.runs.get(runId)).status).toBe("succeeded"));
    const args = { workflowId, revision: 0, nodeId: "translate", versionId: version.id, runId };
    const call = (override: Partial<typeof args> = {}) => qa.call(scope.token, "bind_workflow_draft_agent", { ...args, ...override });
    expect(await call({ runId: "unrelated" })).toMatchObject({ status: "failed", error: { code: "WORKBENCH_FORBIDDEN" } });
    expect(await call({ nodeId: "start" })).toMatchObject({ status: "failed", error: { code: "WORKBENCH_NOT_FOUND" } });
    await qa.agents.updateAgent(agent.id, { revision: agent.revision, systemPrompt: "已改变职责" });
    const untested = await qa.versions.publish(agent.id, {});
    expect(await call({ versionId: untested.id })).toMatchObject({ status: "failed", error: { code: "WORKBENCH_DESIGN_PENDING" } });
    const draft = qa.workflows.getDraft(workflowId);
    const manual = qa.workflows.saveDraft(workflowId, { expectedRevision: draft.revision, draft: { ...draft, summary: "人工变更" } });
    expect(await call()).toMatchObject({ status: "failed", error: { code: "WORKBENCH_CONFLICT" } });
    expect(qa.workflows.getDraft(workflowId)).toEqual(manual);
    expect(await call({ revision: manual.revision })).toMatchObject({ status: "succeeded", resources: [{ id: workflowId, revision: 2 }] });
    const saved = qa.workflows.getDraft(workflowId);
    expect(saved.nodes).toEqual(manual.nodes.map(node => node.id === "translate" && node.kind === "builtin" && node.type === "agent"
      ? { ...node, config: { ...node.config, agentProfileId: agent.id, agentVersionId: version.id } } : node));
    expect(saved).toMatchObject({ summary: manual.summary, edges: manual.edges });
    expect(await call({ revision: saved.revision })).toMatchObject({ status: "succeeded", resources: [{ id: workflowId, revision: 2 }] });
  } finally { await qa.close(); }
}, 15_000);
