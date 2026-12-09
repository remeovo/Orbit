import { expect, it, vi } from "vitest";
import { createWorkbenchFixture } from "../../fixtures/workbench.js";
const auth = "Bearer service-token-for-test-0123456789abcdef";

it("工具绑定活动回合与服务身份，真实创建只执行一次，参数变化/过期授权/伪造身份均拒绝", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const session = qa.state.create({ modelId: "qa" }); qa.state.begin(session.id, { turnId: "first", revision: 0, message: "创建译者" });
    const { token } = qa.grants.open(session.id, "first");
    const call = { operationId: "create", tool: "create_agent", arguments: { name: "译者", systemPrompt: "翻译中文", modelId: "qa" } };
    for (const [grant, identity] of [[undefined, auth], [token, "Bearer wrong"], ["forged", auth]]) await expect(qa.operations.call(grant, identity, call)).rejects.toMatchObject({ status: 403 });
    const first = await qa.operations.call(token, auth, call), replay = await qa.operations.call(token, auth, call);
    expect(first).toEqual(replay); expect(first.status).toBe("succeeded");
    expect(await qa.agents.listAgents()).toHaveLength(1);
    expect(qa.state.get(session.id).resources).toEqual([{ type: "agent", id: first.reservedId, revision: 0 }]);
    expect(JSON.stringify(qa.state.get(session.id))).not.toContain(token);
    await expect(qa.operations.call(token, auth, { ...call, arguments: { ...call.arguments, name: "另一个" } })).rejects.toMatchObject({ status: 409 });
    await expect(qa.operations.call(token, auth, { ...call, operationId: "host", arguments: { ...call.arguments, allowedToolIds: ["bash"] } })).rejects.toMatchObject({ status: 400 });
    qa.state.cancel(session.id, "first");
    await expect(qa.operations.call(token, auth, { ...call, operationId: "late" })).rejects.toMatchObject({ status: 403 });
    qa.grants.close(token); await expect(qa.operations.call(token, auth, call)).rejects.toMatchObject({ status: 403 });
  } finally { await qa.close(); }
});
it("只修改指定字段并绑定目标修订，手动更新后旧请求失败且保留其他配置", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const card = await qa.agents.createAgent({ name: "译者", systemPrompt: "只输出译文", description: "保留说明", configuration: { modelId: "qa", allowedToolIds: ["read_file"], outputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } } });
    const session = qa.state.create({ modelId: "qa" }); qa.state.begin(session.id, { turnId: "first", revision: 0, message: "改名" });
    const { token } = qa.grants.open(session.id, "first");
    const call = { operationId: "edit", tool: "update_agent", arguments: { agentId: card.id, revision: 0, patch: { name: "技术翻译" } } };
    expect((await qa.operations.call(token, auth, call)).status).toBe("succeeded");
    expect(await qa.agents.getAgent(card.id)).toMatchObject({ name: "技术翻译", systemPrompt: card.systemPrompt, description: card.description, configuration: card.configuration, revision: 1 });
    const stale = await qa.operations.call(token, auth, { ...call, operationId: "stale" }); expect(stale).toMatchObject({ status: "failed", error: { code: "WORKBENCH_CONFLICT" } });
    await expect(qa.versions.draftSnapshot(card.id, 0)).rejects.toMatchObject({ code: "AGENT_REVISION_CONFLICT" });
    const deniedRun = await qa.operations.call(token, auth, { operationId: "foreign", tool: "get_run", arguments: { runId: "foreign" } });
    expect(deniedRun).toMatchObject({ status: "failed", error: { code: "WORKBENCH_FORBIDDEN" } });
  } finally { await qa.close(); }
});
it("正在执行的操作拒绝重复，用户停止后仍保存已产生的真实资源", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const session = qa.state.create({ modelId: "qa" }); qa.state.begin(session.id, { turnId: "first", revision: 0, message: "创建" });
    const { token } = qa.grants.open(session.id, "first");
    const original = qa.agents.createAgent.bind(qa.agents);
    let release!: () => void;
    const gate = new Promise<void>(done => { release = done; });
    const create = vi.spyOn(qa.agents, "createAgent").mockImplementation(async (...args) => { await gate; return original(...args); });
    const call = { operationId: "inflight", tool: "create_agent", arguments: { name: "译者", systemPrompt: "翻译", modelId: "qa" } };
    const pending = qa.operations.call(token, auth, call);
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    await expect(qa.operations.call(token, auth, call)).rejects.toMatchObject({ status: 409 });
    qa.state.cancel(session.id, "first"); qa.grants.abort(session.id, "first"); release();
    expect((await pending).status).toBe("succeeded"); expect(await qa.agents.listAgents()).toHaveLength(1);
    expect(qa.state.get(session.id)).toMatchObject({ turns: [{ status: "cancelled" }], operations: [{ status: "succeeded" }], resources: [{ type: "agent" }] });
  } finally { await qa.close(); }
});
it("副作用后日志失败或进程中断保留待核对状态，不重复创建", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const session = qa.state.create({ modelId: "qa" }); qa.state.begin(session.id, { turnId: "first", revision: 0, message: "创建" });
    const { token } = qa.grants.open(session.id, "first");
    const original = qa.state.recordOperation.bind(qa.state);
    const record = vi.spyOn(qa.state, "recordOperation").mockImplementation(operation => { if (operation.status === "succeeded") throw new Error("fixture disk failure"); return original(operation); });
    const call = { operationId: "uncertain", tool: "create_agent", arguments: { name: "译者", systemPrompt: "翻译", modelId: "qa" } };
    const result = await qa.operations.call(token, auth, call);
    expect(result.status).toBe("reconciliation_required"); expect(await qa.agents.listAgents()).toHaveLength(1);
    record.mockRestore(); expect(await qa.operations.call(token, auth, call)).toEqual(result); expect(await qa.agents.listAgents()).toHaveLength(1);
    qa.state.complete(session.id, "first", { error: { code: "WORKBENCH_MODEL_FAILED", message: "失败" } });
    qa.state.begin(session.id, { turnId: "next", revision: qa.state.get(session.id).revision, message: "继续" });
    const second = qa.grants.open(session.id, "next");
    expect(await qa.operations.call(second.token, auth, { ...call, operationId: "new-id" })).toEqual(result);
    expect(await qa.agents.listAgents()).toHaveLength(1);
    qa.repository.saveOperation({ ...result, status: "running" }); qa.operations.onModuleInit();
    expect(qa.repository.operations(session.id)[0]?.status).toBe("reconciliation_required");
  } finally { await qa.close(); }
});
