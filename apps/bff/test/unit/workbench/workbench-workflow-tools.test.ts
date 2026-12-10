import { expect, it } from "vitest";
import { createWorkbenchFixture } from "../../fixtures/workbench.js";
import { builderProfile } from "../../fixtures/builder-profile.js";
import { builderWorkflowFixture } from "../../../../agent-cli/test/fixtures/builder-workflow-design.js";
import type { AgentBuilderTurnInput } from "@orbit/runtime-contracts";
const auth = "Bearer service-token-for-test-0123456789abcdef";
const progress = { generation: { calls: 2, completedCalls: 2, knownUsageCalls: 0 }, summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 18000, contextWindowTokens: 16000 };

async function setup() {
  const inputs: AgentBuilderTurnInput[] = [];
  const qa = await createWorkbenchFixture(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === "/model-connections") return Response.json({ connections: [], configuredModels: ["qa"], defaultModel: "qa" });
    if (path === "/agent-builder/profile") return Response.json(builderProfile);
    if (path !== "/agent-builder/turn") throw new Error(`unexpected ${path}`);
    const input: AgentBuilderTurnInput = JSON.parse(String(init?.body)); inputs.push(input);
    const design = input.workflowDesign ?? builderWorkflowFixture("qa", "parallel");
    const versions = qa.versions.list();
    const workflowDesign = { ...design, roles: design.roles.map((role, i) => ({ id: role.id, purpose: role.purpose, agentVersionId: versions[i]!.id })) };
    if (input.message.includes("只改名称")) workflowDesign.draft = { ...workflowDesign.draft, name: "新流程名称" };
    const contextSnapshot = { sessionRevision: input.sessionRevision, memoryRevision: 0, includedMessageIds: input.history.map(m => m.id), estimatedInputTokens: 1000, inputBudgetTokens: 7808, contextWindowTokens: 16000, outputReserveTokens: 4096, toolReserveTokens: 4096, estimator: "tokenx-1.3-margin-20pct", summaryCalls: 0 };
    return new Response([{ type: "profile", profile: builderProfile }, { type: "progress", progress }, { type: "operation", operation: { tool: "update_workflow_design", status: "succeeded", detail: "设计流程", fields: [] } }, { type: "result", result: { text: "流程设计已完成，请确认", plan: input.plan, workflowDesign, operations: [{ tool: "update_workflow_design", status: "succeeded", detail: "设计流程", fields: [] }], progress, profile: builderProfile, skillVersion: `agent-authoring@${builderProfile.skill.version}`, contextSnapshot } }].map(e => JSON.stringify(e) + "\n").join(""));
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
