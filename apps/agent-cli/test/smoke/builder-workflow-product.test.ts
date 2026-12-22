import { afterEach, expect, it, vi } from "vitest";
import { createBuilderProductRuntime } from "../fixtures/builder-product-runtime.js";
import { builderWorkflowFixture } from "../fixtures/builder-workflow-design.js";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
for (const shape of ["serial", "parallel", "condition"] as const) it(`${shape}：缺少角色先建立并真实独立验证，落地后执行 WORKFLOW；固定版本不跟随草稿变更`, async () => {
  const qa = await createBuilderProductRuntime(); cleanup.push(qa.close);
  let session = await qa.builder.create({ modelId: "qa", mode: "workflow" });
  const design = builderWorkflowFixture("qa", shape);
  session = await qa.workflow.update(session.id, session.revision, design);
  await expect(qa.workflow.materialize(session.id, session.revision)).rejects.toThrow("独立验证");
  for (const role of design.roles) {
    session = await qa.workflow.prepareRole(session.id, session.revision, role.id);
    const id = session.workflowRoles!.find(state => state.roleId === role.id)!.agentId;
    expect((await qa.agents.getAgent(id))?.configuration?.allowedToolIds).toEqual([]);
    session = await qa.workflow.testRole(session.id, session.revision, role.id);
    await vi.waitFor(async () => expect((await qa.workflow.status(session.id)).roles.find(item => item.roleId === role.id)?.status).toBe("succeeded"), { timeout: 5000 });
  }
  session = await qa.workflow.materialize(session.id, session.revision);
  const draft = qa.workflows.getDraft(session.workflowDraftId!);
  expect(qa.workflows.previewImport(draft).publishable).toBe(true);
  expect(draft.nodes.filter(node => node.kind === "builtin" && node.type === "agent").every(node => !JSON.stringify(node).includes("role:"))).toBe(true);
  const count = qa.versions.list().length;
  session = await qa.workflow.materialize(session.id, session.revision); expect(qa.versions.list()).toHaveLength(count); expect(qa.workflows.listDrafts()).toHaveLength(1);
  const started = await qa.runs.start({ workflowId: draft.id, mode: "draft", inputs: { text: "Orbit shipped 120 items." } });
  await vi.waitFor(async () => expect((await qa.runs.get(started.id)).status).toBe("succeeded"), { timeout: 8000 });
  expect((await qa.runs.get(started.id)).output).toBeDefined();
  const before = qa.versions.list()[0]!; const card = (await qa.agents.getAgent(before.agentProfileId))!;
  await qa.agents.updateAgent(card.id, { revision: card.revision, systemPrompt: "完全改变职责" });
  expect(qa.versions.get(before.id)).toEqual(before);
  const reused = builderWorkflowFixture("qa", shape);
  reused.roles = reused.roles.map((role, index) => ({ id: role.id, purpose: role.purpose, agentVersionId: qa.versions.list()[index]!.id }));
  let second = await qa.builder.create({ modelId: "qa", mode: "workflow" }); second = await qa.workflow.update(second.id, second.revision, reused);
  second = await qa.workflow.materialize(second.id, second.revision); expect(second.workflowDraftId).toBeTruthy(); expect(qa.versions.list()).toHaveLength(count);
}, 20000);
it("待确认问题、配置变化、错误/未完成测试、越权节点和会话隔离不能绕过落地检查", async () => {
  const qa = await createBuilderProductRuntime(); cleanup.push(qa.close);
  let session = await qa.builder.create({ modelId: "qa", mode: "workflow" }); const design = builderWorkflowFixture("qa");
  session = await qa.workflow.update(session.id, session.revision, { ...design, openQuestions: ["确认审校方向"] });
  await expect(qa.workflow.materialize(session.id, session.revision)).rejects.toMatchObject({
    code: "BUILDER_WORKFLOW_PENDING", message: expect.stringContaining("确认审校方向"),
  });
  session = await qa.workflow.update(session.id, session.revision, design);
  session = await qa.workflow.prepareRole(session.id, session.revision, "translator");
  await expect(qa.workflow.testRole(session.id, 0, "translator")).rejects.toMatchObject({ code: "BUILDER_CONFLICT" });
  const changed = structuredClone(design); changed.roles[0]!.plan!.preferences = "正式英语";
  session = await qa.workflow.update(session.id, session.revision, changed);
  await expect(qa.workflow.testRole(session.id, session.revision, "translator")).rejects.toThrow("当前配置");
  const other = await qa.builder.create({ modelId: "qa", mode: "workflow" });
  await expect(qa.workflow.testRole(other.id, other.revision, "translator")).rejects.toThrow("形成流程设计");
  expect(qa.workflows.listDrafts()).toEqual([]);
});
it("多轮设计经真实 BFF HTTP/NDJSON 落盘，分页与归档/删除恢复不扩大模型权限", async () => {
  const { createBffHttpServer } = await import("../../../bff/src/server.js");
  const { join } = await import("node:path");
  const design = builderWorkflowFixture("qa"); const qa = await createBuilderProductRuntime({ design }); cleanup.push(qa.close);
  const server = await createBffHttpServer({ agentBaseUrl: "http://127.0.0.1:9999", fetchImpl: qa.fetchImpl, filePath: join(qa.root, "http-state.json"), workflowDataRoot: join(qa.root, "http-workflows"), skillDataRoot: join(qa.root, "http-skills"), skillsRoot: join(qa.root, "http-builtin"), registryServiceUrl: "", remoteRegistryUrl: join(qa.root, "registry.json") });
  cleanup.unshift(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); const address = server.address(); if (!address || typeof address === "string") throw new Error("listen");
  const base = `http://127.0.0.1:${address.port}`;
  async function api(path: string, body?: unknown, method = "POST") { const response = await fetch(base + path, { method: body ? method : "GET", headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, ...await response.json() }; }
  let session = (await api("/api/agent-builder/sessions", { mode: "workflow", modelId: "qa" })).data;
  for (let i = 0; i < 2; i++) {
    const response = await fetch(base + `/api/agent-builder/sessions/${session.id}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: session.revision, modelId: "qa", message: i ? "保留角色，确认先翻译再审校" : "设计一个英文翻译与审校流程，输入原文，输出中文审校结果", turnId: `workflow-${i}` }) });
    const events = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
    expect(events.at(-1)?.type, JSON.stringify(events.at(-1))).toBe("session"); session = events.at(-1).session;
    expect(session.workflowDesign).toEqual(design); expect(session.messages).toHaveLength((i + 1) * 2);
  }
  const page = await api("/api/agent-builder/session-pages?mode=workflow&limit=1"); expect(page.data.items).toHaveLength(1); expect(JSON.stringify(page.data)).not.toContain("systemPrompt");
  const history = await api(`/api/agent-builder/sessions/${session.id}/history?limit=1`); expect(history.data.messages).toHaveLength(2); expect(history.data.nextBeforeId).toBe("workflow-1");
  let change = await api(`/api/agent-builder/sessions/${session.id}/lifecycle`, { revision: session.revision, lifecycle: "archived" }, "PATCH"); expect(change.status).toBe(200); session = change.data;
  expect((await api(`/api/agent-builder/sessions/${session.id}/workflow/materialize`, { revision: session.revision })).status).toBe(409);
  change = await api(`/api/agent-builder/sessions/${session.id}/lifecycle`, { revision: session.revision, lifecycle: "deleted" }, "PATCH"); session = change.data;
  expect((await api(`/api/agent-builder/sessions/${session.id}`)).status).toBe(404);
  session = (await api(`/api/agent-builder/sessions/${session.id}/lifecycle`, { revision: session.revision, lifecycle: "active" }, "PATCH")).data;
  expect(session.workflowDesign).toEqual(design); expect(qa.provider.requests).toHaveLength(4);
}, 15000);
it("模型失败后不能生成 WORKFLOW；卡片被手动修改或测试输入变化后旧测试不能沿用", async () => {
  const qa = await createBuilderProductRuntime(); cleanup.push(qa.close);
  let session = await qa.builder.create({ modelId: "qa", mode: "workflow" }); const design = builderWorkflowFixture("qa");
  session = await qa.workflow.update(session.id, session.revision, design);
  session = await qa.workflow.prepareRole(session.id, session.revision, "translator");
  qa.provider.state.statusCode = 403;
  session = await qa.workflow.testRole(session.id, session.revision, "translator");
  await vi.waitFor(async () => expect((await qa.workflow.status(session.id)).roles[0]?.status).toBe("failed"));
  await expect(qa.workflow.materialize(session.id, session.revision)).rejects.toThrow("试跑未通过");
  qa.provider.state.statusCode = 200;
  const state = session.workflowRoles![0]!; const card = (await qa.agents.getAgent(state.agentId))!;
  await qa.agents.updateAgent(card.id, { revision: card.revision, systemPrompt: "用户手动修改职责" });
  await expect(qa.workflow.testRole(session.id, session.revision, "translator")).rejects.toMatchObject({ code: "BUILDER_CONFLICT" });
  const changed = structuredClone(design); changed.roles[0]!.testInputs = { text: "不同的测试输入" };
  session = await qa.workflow.update(session.id, session.revision, changed);
  await expect(qa.workflow.testRole(session.id, session.revision, "translator")).rejects.toThrow("当前配置");
  expect(qa.workflows.listDrafts()).toEqual([]); expect(qa.versions.list()).toEqual([]);
});
it("保存失败后的角色创建和已接受的独立试跑可恢复，不重复创建卡片或模型请求", async () => {
  const qa = await createBuilderProductRuntime(); cleanup.push(qa.close);
  let session = await qa.builder.create({ modelId: "qa", mode: "workflow" }); session = await qa.workflow.update(session.id, session.revision, builderWorkflowFixture("qa"));
  const update = qa.store.updateSection.bind(qa.store); let failRevision = session.revision + 1;
  const spy = vi.spyOn(qa.store, "updateSection").mockImplementation(async (key, fallback, callback) => update(key, fallback, value => {
    const candidate = callback(value);
    if (key === "agent-builder-sessions" && JSON.stringify(candidate).includes(`"revision":${failRevision}`)) { failRevision = -1; throw new Error("fixture disk failure"); }
    return candidate;
  }));
  await expect(qa.workflow.prepareRole(session.id, session.revision, "translator")).rejects.toThrow("disk failure");
  session = await qa.workflow.prepareRole(session.id, session.revision, "translator");
  expect(await qa.agents.listAgents()).toHaveLength(1);
  failRevision = session.revision + 1;
  await expect(qa.workflow.testRole(session.id, session.revision, "translator")).rejects.toThrow("disk failure");
  const calls = qa.provider.requests.length;
  session = await qa.workflow.testRole(session.id, session.revision, "translator"); spy.mockRestore();
  await vi.waitFor(async () => expect((await qa.workflow.status(session.id)).roles[0]?.status).toBe("succeeded"));
  expect(qa.workbench.history(session.workflowRoles![0]!.agentId)).toHaveLength(1);
  expect(qa.provider.requests.length).toBe(Math.max(1, calls));
});
it("角色卡片在试跑后被修改，状态立即标为配置变化，不展示旧结果为当前通过", async () => {
  const qa = await createBuilderProductRuntime(); cleanup.push(qa.close);
  let session = await qa.builder.create({ mode: "workflow", modelId: "qa" }); session = await qa.workflow.update(session.id, session.revision, builderWorkflowFixture("qa"));
  session = await qa.workflow.prepareRole(session.id, session.revision, "translator"); session = await qa.workflow.testRole(session.id, session.revision, "translator");
  await vi.waitFor(async () => expect((await qa.workflow.status(session.id)).roles[0]?.status).toBe("succeeded"));
  const state = session.workflowRoles![0]!, card = (await qa.agents.getAgent(state.agentId))!;
  await qa.agents.updateAgent(card.id, { revision: card.revision, systemPrompt: "手工修改了职责" });
  const current = (await qa.workflow.status(session.id)).roles[0];
  expect(current?.status).toBe("configuration_changed"); expect(current).not.toHaveProperty("output");
});
it("已经生成的 WORKFLOW 被删除后，再次生成应恢复同一设计的草稿，不因旧 ID 永久失败", async () => {
  const qa = await createBuilderProductRuntime(); cleanup.push(qa.close);
  let session = await qa.builder.create({ mode: "workflow", modelId: "qa" }); session = await qa.workflow.update(session.id, session.revision, builderWorkflowFixture("qa"));
  for (const roleId of ["translator", "reviewer"]) {
    session = await qa.workflow.prepareRole(session.id, session.revision, roleId); session = await qa.workflow.testRole(session.id, session.revision, roleId);
    await vi.waitFor(async () => expect((await qa.workflow.status(session.id)).roles.find(role => role.roleId === roleId)?.status).toBe("succeeded"));
  }
  session = await qa.workflow.materialize(session.id, session.revision); const id = session.workflowDraftId!;
  qa.workflows.deleteDraft(id, qa.workflows.getDraft(id).revision);
  session = await qa.workflow.materialize(session.id, session.revision);
  expect(session.workflowDraftId).toBe(id); expect(qa.workflows.getDraft(id)).toBeDefined();
});
it("升级前保存的无产物映射设计也不能绕过生成门禁", async () => {
  const qa = await createBuilderProductRuntime(); cleanup.push(qa.close);
  let session = await qa.builder.create({ mode: "workflow", modelId: "qa" });
  const old = builderWorkflowFixture("qa");
  const end = old.draft.nodes.find(node => node.kind === "builtin" && node.type === "end");
  if (!end || end.kind !== "builtin" || end.type !== "end") throw new Error("missing end");
  end.config.outputs = [{ id: "result", name: "结果" }];
  session = await qa.builder.editSession(session.id, session.revision, async current => ({ ...current, workflowDesign: old }));
  await expect(qa.workflow.materialize(session.id, session.revision)).rejects.toMatchObject({ code: "BUILDER_WORKFLOW_GRAPH_INVALID" });
  expect(qa.workflows.listDrafts()).toEqual([]); expect(qa.versions.list()).toEqual([]);
});
