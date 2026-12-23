import { expect, it } from "vitest";
import { createWorkbenchFixture } from "../../fixtures/workbench.js";
import { builderProfile } from "../../fixtures/builder-profile.js";
import { builderWorkflowFixture } from "../../../../agent-cli/test/fixtures/builder-workflow-design.js";
import { BUILDER_RUN_LIMITS, WORKBENCH_RUN_LIMITS, type AgentBuilderTurnInput } from "@orbit/runtime-contracts";
const auth = "Bearer service-token-for-test-0123456789abcdef";
const progress = { generation: { calls: 2, completedCalls: 2, knownUsageCalls: 0 }, summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 18000, contextWindowTokens: 16000 };

async function setup(runError?: { code: string; message: string }) {
  const inputs: AgentBuilderTurnInput[] = [];
  const qa = await createWorkbenchFixture(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === "/model-connections") return Response.json({ connections: [], configuredModels: ["qa"], defaultModel: "qa" });
    if (path === "/agent-builder/profile") return Response.json(builderProfile);
    if (path === "/workflow-runs" && runError) return Response.json({ ok: false, error: runError }, { status: 400 });
    if (path !== "/agent-builder/turn") throw new Error(`unexpected ${path}`);
    const input: AgentBuilderTurnInput = JSON.parse(String(init?.body)); inputs.push(input);
    const design = input.workflowDesign ?? builderWorkflowFixture("qa", "parallel");
    const versions = qa.versions.list();
    const workflowDesign = { ...design, roles: design.roles.map((role, i) => ({ id: role.id, purpose: role.purpose, agentVersionId: versions[i]!.id })) };
    if (input.message.includes("只改名称")) workflowDesign.draft = { ...workflowDesign.draft, name: "新流程名称" };
    if (input.message.includes("字段名待定")) workflowDesign.openQuestions = ["最终字段用 text 还是 result？"];
    if (input.message.includes("确认用 text")) workflowDesign.openQuestions = [];
    const contextSnapshot = { sessionRevision: input.sessionRevision, memoryRevision: 0, includedMessageIds: input.history.map(m => m.id), estimatedInputTokens: 1000, inputBudgetTokens: 7808, contextWindowTokens: 16000, outputReserveTokens: 4096, toolReserveTokens: 4096, estimator: "tokenx-1.3-margin-20pct", summaryCalls: 0 };
    const operation = { tool: "update_workflow_design", status: "succeeded", detail: "设计流程", fields: [] };
    const textOnly = input.message === "先给我可确认的方案";
    return new Response([
      { type: "profile", profile: builderProfile }, { type: "progress", progress },
      ...(textOnly ? [] : [{ type: "operation", operation }]),
      { type: "result", result: { text: "流程设计已完成，请确认", plan: input.plan, ...(textOnly ? {} : { workflowDesign }),
        operations: textOnly ? [] : [operation], progress, profile: builderProfile, skillVersion: `agent-authoring@${builderProfile.skill.version}`, contextSnapshot } },
    ].map(e => JSON.stringify(e) + "\n").join(""));
  });
  for (const name of ["翻译", "审校"]) { const card = await qa.agents.createAgent({ name, systemPrompt: name, configuration: { modelId: "qa" } }); await qa.versions.publish(card.id, {}); }
  const session = qa.state.create({ modelId: "qa" });
  const begin = (id: string, message: string) => { qa.state.begin(session.id, { turnId: id, revision: qa.state.get(session.id).revision, message }); const scope = qa.grants.open(session.id, id); scope.grant.mainProgress = { ...progress, generation: { calls: 1, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 5000 }; return scope; };
  return { ...qa, session, inputs, begin };
}
it("主助手委派流程设计，复用固定角色、多轮续接、幂等保存并暴露可编辑草稿引用", async () => {
  const qa = await setup();
  try {
    const first = qa.begin("one", "设计翻译和审校并行流程");
    const op = await qa.operations.call(first.token, auth, { operationId: "design", tool: "design_workflow", arguments: { message: "设计翻译和审校并行流程" } });
    expect(op.status, JSON.stringify(op.error)).toBe("succeeded");
    let view = qa.state.get(qa.session.id); expect(view.tasks).toHaveLength(1); expect(view.tasks[0]?.kind).toBe("workflow-design");
    const task = view.tasks[0]!, designId = task.designSessionId!;
    qa.state.complete(view.id, "one", { reply: "等待确认" }); qa.grants.close(first.token);
    const second = qa.begin("two", "只改名称");
    const continued = await qa.operations.call(second.token, auth, { operationId: "continue", tool: "design_workflow", arguments: { taskId: task.id, message: "只改名称" } });
    expect(continued.status).toBe("succeeded"); expect(qa.inputs[1]?.sessionId).toBe(designId); expect(qa.inputs[1]?.mode).toBe("workflow");
    const design = await qa.builder.get(designId); expect(design.workflowDesign?.draft.name).toBe("新流程名称");
    const payload = { operationId: "save", tool: "save_workflow_design", arguments: { taskId: task.id, revision: design.revision } };
    const saved = await qa.operations.call(second.token, auth, payload);
    expect(saved.status).toBe("succeeded"); expect(saved.resources[0]?.type).toBe("workflow");
    expect(await qa.operations.call(second.token, auth, payload)).toEqual(saved);
    view = qa.state.get(view.id); expect(view.resources.filter(r => r.type === "workflow")).toHaveLength(1);
    expect(await qa.agents.listAgents()).toHaveLength(2);
    const draft = qa.workflows.getDraft(saved.resources[0]!.id); expect(draft.nodes.some(n => n.type === "parallel")).toBe(true);
    expect(draft.nodes.filter(n => n.kind === "builtin" && n.type === "agent").every(n => n.kind === "builtin" && n.type === "agent" && qa.versions.get(n.config.agentVersionId))).toBe(true);
  } finally { await qa.close(); }
});

it("流程设计不消耗主助手共享的累计 Token 配额，实际用量仍关联设计任务", async () => {
  const qa = await setup();
  try {
    const scope = qa.begin("design-without-shared-quota", "设计翻译和审校流程");
    scope.grant.mainProgress!.reservedTokens = WORKBENCH_RUN_LIMITS.maxReservedTokens - 10_000;
    const operation = await qa.operations.call(scope.token, auth, { operationId: "design", tool: "design_workflow", arguments: { message: "设计翻译和审校流程" } });
    expect(operation).toMatchObject({ status: "succeeded", result: { executionUsage: { calls: 2, reservedTokens: 0, toolCalls: 1 } } });
    expect(qa.inputs[0]?.executionBudget?.maxReservedTokens).toBe(BUILDER_RUN_LIMITS.maxReservedTokens);
    expect(qa.state.get(qa.session.id).tasks[0]?.progress).toEqual(progress);
  } finally { await qa.close(); }
});

it("设计问题阻止生成草稿并保留待确认任务，回答后可在原任务生成一次", async () => {
  const qa = await setup();
  try {
    const first = qa.begin("question", "设计翻译流程，字段名待定");
    const design = await qa.operations.call(first.token, auth, { operationId: "design-pending", tool: "design_workflow", arguments: { message: "设计翻译流程，字段名待定" } });
    const task = qa.state.get(qa.session.id).tasks[0]!;
    const questions = { canSaveDraft: false, openQuestions: ["最终字段用 text 还是 result？"] };
    expect(design).toMatchObject({ status: "succeeded", result: { design: questions } });
    const inspect = await qa.operations.call(first.token, auth, { operationId: "inspect-pending", tool: "get_workflow_design", arguments: { taskId: task.id } });
    expect(inspect.result?.design).toMatchObject(questions);
    const pending = await qa.operations.call(first.token, auth, { operationId: "save-pending", tool: "save_workflow_design", arguments: { taskId: task.id, revision: design.result?.revision } });
    expect(pending).toMatchObject({ status: "failed", resources: [], error: { code: "WORKBENCH_DESIGN_PENDING", message: expect.stringContaining(questions.openQuestions[0]) } });
    expect(qa.state.get(qa.session.id).tasks[0]).toMatchObject({ status: "awaiting_user", question: expect.stringContaining(questions.openQuestions[0]), resources: [] });
    expect(qa.workflows.listDrafts()).toHaveLength(0);
    qa.state.complete(qa.session.id, "question", { reply: questions.openQuestions[0]! }); qa.grants.close(first.token);

    const next = qa.begin("answer", "确认用 text，生成草稿");
    const updated = await qa.operations.call(next.token, auth, { operationId: "design-answered", tool: "design_workflow", arguments: { taskId: task.id, message: "确认用 text" } });
    expect(updated).toMatchObject({ status: "succeeded", result: { taskId: task.id, designSessionId: task.designSessionId, design: { canSaveDraft: true, openQuestions: [] } } });
    const request = { operationId: "save-answered", tool: "save_workflow_design", arguments: { taskId: task.id, revision: updated.result?.revision } };
    const saved = await qa.operations.call(next.token, auth, request);
    expect(saved).toMatchObject({ status: "succeeded", resources: [{ type: "workflow" }] });
    expect(await qa.operations.call(next.token, auth, request)).toEqual(saved);
    expect(qa.workflows.listDrafts()).toHaveLength(1);
  } finally { await qa.close(); }
});

it("子助手只回复文字时，委派和读取回执均明确表示没有已保存的流程设计", async () => {
  const qa = await setup();
  try {
    const first = qa.begin("text-only", "先给我可确认的方案");
    const proposed = await qa.operations.call(first.token, auth, { operationId: "propose", tool: "design_workflow", arguments: { message: "先给我可确认的方案" } });
    const task = qa.state.get(qa.session.id).tasks[0]!;
    expect(proposed).toMatchObject({ status: "succeeded", result: { design: null } });
    const read = await qa.operations.call(first.token, auth, { operationId: "read", tool: "get_workflow_design", arguments: { taskId: task.id } });
    expect(read).toMatchObject({ status: "succeeded", result: { design: null } });
    expect(qa.workflows.listDrafts()).toHaveLength(0);
    qa.state.complete(qa.session.id, "text-only", { reply: "等待继续设计" }); qa.grants.close(first.token);

    const next = qa.begin("confirm", "确认方案并生成草稿");
    const refreshed = await qa.operations.call(next.token, auth, { operationId: "prepare", tool: "design_workflow", arguments: { taskId: task.id, message: "写入确认后的流程方案" } });
    expect(refreshed).toMatchObject({ status: "succeeded", result: { taskId: task.id, design: { canSaveDraft: true } } });
    const saved = await qa.operations.call(next.token, auth, { operationId: "save", tool: "save_workflow_design", arguments: { taskId: task.id, revision: refreshed.result?.revision } });
    expect(saved).toMatchObject({ status: "succeeded", resources: [{ type: "workflow" }] });
    expect(qa.workflows.listDrafts()).toHaveLength(1);
  } finally { await qa.close(); }
});

it("画布人工修改后原任务拒绝覆盖；显式从最新画布派生时保留新名称与固定角色", async () => {
  const qa = await setup();
  try {
    const first = qa.begin("one", "设计流程");
    const created = await qa.operations.call(first.token, auth, { operationId: "design", tool: "design_workflow", arguments: { message: "设计流程" } }); expect(created.status).toBe("succeeded");
    const task = qa.state.get(qa.session.id).tasks[0]!, design = await qa.builder.get(task.designSessionId!);
    const saved = await qa.operations.call(first.token, auth, { operationId: "save", tool: "save_workflow_design", arguments: { taskId: task.id, revision: design.revision } });
    const draft = qa.workflows.getDraft(saved.resources[0]!.id);
    qa.state.complete(qa.session.id, "one", { reply: "已生成" }); qa.grants.close(first.token);
    const manual = qa.workflows.saveDraft(draft.id, { expectedRevision: draft.revision, draft: { ...draft, name: "用户精调画布" } });
    const next = qa.begin("two", "从最新画布继续设计，只改说明");
    const stale = await qa.operations.call(next.token, auth, { operationId: "old", tool: "design_workflow", arguments: { taskId: task.id, message: "只改说明" } }); expect(stale).toMatchObject({ status: "failed", error: { code: "WORKBENCH_CONFLICT" } });
    const fresh = await qa.operations.call(next.token, auth, { operationId: "fresh", tool: "design_workflow", arguments: { workflowId: draft.id, message: "只改说明" } }); expect(fresh.status, JSON.stringify(fresh.error)).toBe("succeeded");
    expect(qa.inputs.at(-1)?.workflowDesign?.draft.name).toBe("用户精调画布");
    expect(qa.inputs.at(-1)?.workflowDesign?.roles.every(role => role.agentVersionId)).toBe(true);
    expect(qa.workflows.getDraft(draft.id)).toEqual(manual);
    expect(qa.state.get(qa.session.id).tasks).toHaveLength(2);
  } finally { await qa.close(); }
});

it("从已导入的固定角色流程发起专业设计时读取人工保存后的最新修订", async () => {
  const qa = await setup();
  try {
    const first = qa.begin("template", "设计用于导出的流程");
    const design = await qa.operations.call(first.token, auth, { operationId: "design", tool: "design_workflow", arguments: { message: "设计流程" } });
    const saved = await qa.operations.call(first.token, auth, { operationId: "save", tool: "save_workflow_design", arguments: { taskId: design.result?.taskId, revision: design.result?.revision } });
    const source = qa.workflows.exportDraft(saved.resources[0]!.id);
    qa.state.complete(qa.session.id, "template", { reply: "已生成" }); qa.grants.close(first.token);
    const attachment = await qa.attachments.upload(qa.session.id, { kind: "workflow", name: "flow.json", package: source });
    const confirm = qa.begin("import", "确认导入草稿");
    const imported = await qa.operations.call(confirm.token, auth, { operationId: "import", tool: "import_workflow_attachment", arguments: { attachmentId: attachment.id } });
    const draft = qa.workflows.getDraft(imported.resources[0]!.id);
    qa.state.complete(qa.session.id, "import", { reply: "已导入" }); qa.grants.close(confirm.token);
    const manual = qa.workflows.saveDraft(draft.id, { expectedRevision: draft.revision, draft: { ...draft, name: "导入后手工调整" } });
    const next = qa.begin("derive", "按最新画布继续设计");
    const derived = await qa.operations.call(next.token, auth, { operationId: "derive", tool: "design_workflow", arguments: { workflowId: draft.id, message: "按最新画布继续设计" } });
    expect(derived).toMatchObject({ status: "succeeded", resources: [] });
    expect(qa.inputs.at(-1)?.workflowDesign?.draft.name).toBe(manual.name);
    expect(qa.state.get(qa.session.id).tasks.find(task => task.id === derived.result?.taskId)?.source).toEqual({ type: "workflow", id: draft.id, revision: manual.revision });
    expect(qa.workflows.getDraft(draft.id)).toEqual(manual);
  } finally { await qa.close(); }
});

it("工作流输入被拒绝时操作回执保留可修正的错误，没有新运行引用", async () => {
  const runError = { code: "WORKFLOW_RUN_INPUT_INVALID", message: "紧急标记（urgent）应为 boolean，实际为 string。" };
  const qa = await setup(runError);
  try {
    const scope = qa.begin("bad-input", "试跑并检查无效输入");
    const design = await qa.operations.call(scope.token, auth, { operationId: "design", tool: "design_workflow", arguments: { message: "设计流程" } });
    const task = qa.state.get(qa.session.id).tasks[0]!;
    const saved = await qa.operations.call(scope.token, auth, { operationId: "save", tool: "save_workflow_design", arguments: { taskId: task.id, revision: design.result?.revision } });
    const draft = qa.workflows.getDraft(saved.resources[0]!.id);
    const receipt = await qa.operations.call(scope.token, auth, { operationId: "run", tool: "run_workflow", arguments: { workflowId: draft.id, revision: draft.revision, inputs: { urgent: "true" } } });
    expect(receipt).toMatchObject({ status: "failed", resources: [], error: { code: "WORKBENCH_WORKFLOW_INPUT_INVALID", message: runError.message } });
  } finally { await qa.close(); }
});

it("侧栏手工改过的草稿可用最新修订继续微调，过期修订与其他会话保持原样", async () => {
  const qa = await setup();
  try {
    const first = qa.begin("workflow", "设计测试流程");
    const design = await qa.operations.call(first.token, auth, { operationId: "design", tool: "design_workflow", arguments: { message: "设计测试流程" } });
    const materialized = await qa.operations.call(first.token, auth, { operationId: "save", tool: "save_workflow_design", arguments: { taskId: design.result?.taskId, revision: design.result?.revision } });
    const draft = qa.workflows.getDraft(materialized.resources[0]!.id);
    const node = draft.nodes.find(item => item.type === "agent")!;
    qa.state.complete(qa.session.id, "workflow", { reply: "已生成" });
    qa.grants.close(first.token);
    const manual = qa.workflows.saveDraft(draft.id, { expectedRevision: draft.revision, draft: { ...draft, summary: "侧栏手工编辑" } });
    const next = qa.begin("edit", "改节点名");
    const args = { workflowId: draft.id, revision: draft.revision, patch: { node: { id: node.id, label: "复核出货" } } };
    const attempt = (operationId: string, revision = args.revision) => qa.operations.call(next.token, auth, { operationId, tool: "update_workflow_draft", arguments: { ...args, revision } });
    expect(await attempt("stale")).toMatchObject({ status: "failed", error: { code: "WORKBENCH_CONFLICT" } });
    expect(qa.workflows.getDraft(draft.id)).toEqual(manual);
    const updated = await attempt("update", manual.revision);
    expect(updated).toMatchObject({ status: "succeeded", resources: [{ type: "workflow", id: draft.id, revision: manual.revision + 1 }] });
    expect(await attempt("update", manual.revision)).toEqual(updated);
    const saved = qa.workflows.getDraft(draft.id);
    expect(saved).toMatchObject({ summary: manual.summary, revision: manual.revision + 1, edges: manual.edges });
    expect(saved.nodes).toEqual(manual.nodes.map(item => item.id === node.id ? { ...item, label: "复核出货" } : item));
    expect(qa.workflows.listDrafts()).toHaveLength(1);
    const other = qa.state.create({ modelId: "qa" });
    qa.state.begin(other.id, { turnId: "other", revision: 0, message: "编辑别的会话的草稿" });
    const foreign = qa.grants.open(other.id, "other");
    const forbidden = await qa.operations.call(foreign.token, auth, { operationId: "foreign", tool: "update_workflow_draft", arguments: { ...args, revision: saved.revision } });
    expect(forbidden).toMatchObject({ status: "failed", error: { code: "WORKBENCH_FORBIDDEN" } });
    expect(qa.workflows.getDraft(draft.id)).toEqual(saved);
  } finally { await qa.close(); }
});
