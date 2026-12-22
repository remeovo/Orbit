import { SettingsService } from "../../../src/workspace/settings.service.js";
import { WorkbenchError } from "../../../src/workbench/workbench.errors.js";
import { WORKBENCH_AGENT_TOOLS, WORKBENCH_TOOLS } from "@orbit/runtime-contracts";
import { WorkbenchOperations } from "../../../src/workbench/workbench-operations.service.js";
import { WorkbenchToolRegistry } from "../../../src/workbench/workbench-tool-registry.js";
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
    await expect(qa.operations.call(token, auth, { operationId: "space", tool: "run_space_csv", arguments: {} })).rejects.toMatchObject({ status: 403 });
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

it("仅执行已注册的工具，停用 Skill 时仍可操作 Agent 和读取原有操作记录", async () => {
  const qa = await createWorkbenchFixture();
  try {
    expect(new Set(qa.registry.toolIds)).toEqual(new Set(Object.keys(WORKBENCH_TOOLS)));
    const session = qa.state.create({ modelId: "qa" });
    qa.state.begin(session.id, { turnId: "first", revision: 0, message: "查询技能和助手" });
    const { token, grant } = qa.grants.open(session.id, "first");
    const skills = await qa.operations.call(token, auth, { operationId: "skill-list", tool: "list_skills", arguments: {} });
    expect(skills.status).toBe("succeeded");

    const registry = new WorkbenchToolRegistry([{
      definitions: WORKBENCH_AGENT_TOOLS,
      execute: (call, { reservedId, resources, scope }) => qa.tools.execute(call, reservedId, resources, scope.controller.signal),
    }]);
    const operations = new WorkbenchOperations(qa.repository, qa.state, qa.grants, registry);
    for (const tool of ["install_skill", "unknown_tool"]) {
      await expect(operations.call(token, auth, { operationId: "denied", tool, arguments: { skillId: "example", version: "1.0.0" } }))
        .rejects.toMatchObject({ status: 400 });
    }
    expect(grant.calls).toBe(1);
    expect(qa.state.get(session.id).operations).toEqual([skills]);
    const created = await operations.call(token, auth, { operationId: "agent", tool: "create_agent", arguments: { name: "译者", systemPrompt: "翻译", modelId: "qa" } });
    expect(created).toMatchObject({ status: "succeeded", resources: [{ type: "agent", id: created.reservedId, revision: 0 }] });
  } finally { await qa.close(); }
});

it("模型目录和连接测试走各自注册的处理器，只返回公开字段", async () => {
  const connection = { id: "qa-id", reference: "qa-ref", name: "测试模型", apiKey: "fixture-key" };
  const provider = vi.fn<typeof fetch>(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === "/model-connections" && init?.method === "GET") {
      return Response.json({ connections: [connection], configuredModels: [], defaultModel: connection.reference });
    }
    if (path === "/model-connections/qa-id/test" && init?.method === "POST" && JSON.parse(String(init.body)).reference === connection.reference) {
      return Response.json({ ok: true, durationMs: 10 });
    }
    return new Response(null, { status: 404 });
  });
  const qa = await createWorkbenchFixture(provider);
  try {
    const session = qa.state.create({ modelId: "qa" });
    qa.state.begin(session.id, { turnId: "first", revision: 0, message: "查看并测试模型" });
    const { token } = qa.grants.open(session.id, "first");
    const listed = await qa.operations.call(token, auth, { operationId: "models", tool: "list_models", arguments: {} });
    expect(listed.status).toBe("succeeded");
    expect(listed.result).toEqual({ models: [{ reference: "qa-ref", name: "测试模型" }], defaultModel: "qa-ref" });
    const tested = await qa.operations.call(token, auth, { operationId: "model-test", tool: "test_model_connection", arguments: { reference: "qa-ref" } });
    expect(tested).toMatchObject({ status: "succeeded", result: { reference: "qa-ref", passed: true, durationMs: 10 } });
    expect(provider).toHaveBeenCalledTimes(3);
  } finally { await qa.close(); }
});

it("主助手按指定草稿修订发版，重放不重复发布，旧修订不能覆盖当前草稿", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const card = await qa.agents.createAgent({ name: "需求拆解", systemPrompt: "严格依据原文", configuration: { modelId: "qa" } });
    const session = qa.state.create({ modelId: "qa" });
    qa.state.begin(session.id, { turnId: "publish", revision: 0, message: "给需求拆解助手发版" });
    const { token } = qa.grants.open(session.id, "publish");
    const call = { operationId: "publish", tool: "publish_agent_version", arguments: { agentId: card.id, revision: card.revision, releaseNotes: "首次发布" } };
    const published = await qa.operations.call(token, auth, call);
    expect(published).toMatchObject({ status: "succeeded", result: { version: { agentProfileId: card.id, version: 1, releaseNotes: "首次发布" } } });
    expect(await qa.operations.call(token, auth, call)).toEqual(published);
    const [version] = qa.versions.list(card.id);
    expect(version).toMatchObject({ instructions: ["严格依据原文"], modelId: "qa", version: 1 });
    expect(qa.state.get(session.id).resources).toEqual([{ type: "agent", id: card.id, versionId: version!.id, revision: card.revision }]);

    await qa.agents.updateAgent(card.id, { revision: card.revision, systemPrompt: "只输出风险点" });
    expect(await qa.operations.call(token, auth, { ...call, operationId: "stale" })).toMatchObject({ status: "failed", error: { code: "WORKBENCH_CONFLICT" } });
    await expect(qa.operations.call(token, auth, { ...call, operationId: "forged", arguments: { ...call.arguments, systemPrompt: "覆盖发布内容" } })).rejects.toMatchObject({ status: 400 });
    await expect(qa.operations.call(token, auth, { ...call, operationId: "overlong", arguments: { ...call.arguments, releaseNotes: "文".repeat(501) } })).rejects.toMatchObject({ status: 400 });
    expect(qa.versions.list(card.id)).toEqual([version]);
    expect((await qa.agents.getAgent(card.id))?.systemPrompt).toBe("只输出风险点");
  } finally { await qa.close(); }
});


it.each([true, false])("临时查询错误重试三次，沿用操作记录并持久化终态（恢复=%s）", async recovers => {
  const qa = await createWorkbenchFixture();
  try {
    const session = qa.state.create({ modelId: "qa" });
    qa.state.begin(session.id, { turnId: "read", revision: 0, message: "读取 Agent" });
    const { token, grant } = qa.grants.open(session.id, "read");
    const read = vi.spyOn(qa.agents, "listAgents").mockRejectedValue(new WorkbenchError("WORKBENCH_UNAVAILABLE", "查询暂不可用。", 503));
    if (recovers) {
      let attempts = 0;
      read.mockImplementation(async () => {
        if (++attempts < 4) throw new WorkbenchError("WORKBENCH_UNAVAILABLE", "查询暂不可用。", 503);
        return [];
      });
    }
    const call = { operationId: "query", tool: "list_agents", arguments: {} };
    const pending = qa.operations.call(token, auth, call);
    await vi.waitFor(() => expect(qa.state.get(session.id).operations).toMatchObject([{ id: "query", status: "running", retryCount: 1 }]));
    const result = await pending;
    expect(result).toMatchObject({ id: "query", status: recovers ? "succeeded" : "failed", retryCount: 3 });
    expect(await qa.operations.call(token, auth, call)).toEqual(result);
    expect(read).toHaveBeenCalledTimes(4);
    expect(grant.calls).toBe(1);
  } finally { await qa.close(); }
});

it("停止回合时取消查询退避，停掉后续重试", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const session = qa.state.create({ modelId: "qa" });
    qa.state.begin(session.id, { turnId: "stop", revision: 0, message: "读取 Agent" });
    const { token } = qa.grants.open(session.id, "stop");
    const read = vi.spyOn(qa.agents, "listAgents").mockRejectedValue(new WorkbenchError("WORKBENCH_UNAVAILABLE", "查询暂不可用。", 503));
    const pending = qa.operations.call(token, auth, { operationId: "query", tool: "list_agents", arguments: {} });
    await vi.waitFor(() => expect(qa.state.get(session.id).operations[0]?.retryCount).toBe(1));
    qa.state.cancel(session.id, "stop");
    qa.grants.abort(session.id, "stop");
    await expect(pending).resolves.toMatchObject({ status: "failed" });
    expect(read).toHaveBeenCalledOnce();
  } finally { await qa.close(); }
});

it("主对话与资料页共用本人资料，修改不同字段可合并，同字段冲突与重放有明确结果", async () => {
  const qa = await createWorkbenchFixture();
  try {
    await qa.store.writeSection("profile", { displayName: "原昵称", description: "原简介", subject: "旧资料中的身份字段" });
    const session = qa.state.create({ modelId: "qa" });
    qa.state.begin(session.id, { turnId: "profile", revision: 0, message: "查询我的昵称，再把昵称改成验收用户" });
    const { token } = qa.grants.open(session.id, "profile");
    const read = { operationId: "profile-read", tool: "get_my_profile", arguments: {} };
    const edit = { operationId: "profile-write", tool: "update_my_display_name", arguments: { displayName: " 验收用户 ", expectedDisplayName: "原昵称" } };
    expect(await qa.operations.call(token, auth, read)).toMatchObject({ status: "succeeded", result: { profile: { displayName: "原昵称", description: "原简介" } } });
    expect((await qa.operations.call(token, auth, read)).result).toEqual({ profile: { displayName: "原昵称", description: "原简介" } });
    await expect(qa.operations.call(token, auth, { ...edit, arguments: { ...edit.arguments, userId: "another" } })).rejects.toMatchObject({ status: 400 });
    await expect(qa.operations.call(token, auth, { ...edit, arguments: { ...edit.arguments, displayName: " " } })).rejects.toMatchObject({ status: 400 });
    const saved = await qa.operations.call(token, auth, edit);
    expect(saved).toMatchObject({ status: "succeeded", resources: [], result: { profile: { displayName: "验收用户", description: "原简介" } } });
    await qa.profile.updateProfile({ description: "页面简介", expected: { description: "原简介" } });
    expect(await qa.operations.call(token, auth, edit)).toEqual(saved);
    expect(await qa.profile.getProfile()).toEqual({ displayName: "验收用户", description: "页面简介" });
    await expect(qa.profile.updateProfile({ displayName: "旧页面昵称", expected: { displayName: "原昵称" } })).rejects.toMatchObject({ code: "PROFILE_CONFLICT" });
    const stale = await qa.operations.call(token, auth, { ...edit, operationId: "stale-name" });
    expect(stale).toMatchObject({ status: "failed", error: { code: "PROFILE_CONFLICT" } });
    expect(await qa.profile.getProfile()).toEqual({ displayName: "验收用户", description: "页面简介" });
  } finally { await qa.close(); }
});

it("本地主对话和资料设置共用主题，拒绝旧值或额外字段，重放不覆盖手动修改", async () => {
  const qa = await createWorkbenchFixture();
  const settings = new SettingsService(qa.store);
  try {
    const session = qa.state.create({ modelId: "qa" });
    qa.state.begin(session.id, { turnId: "theme", revision: 0, message: "把界面切到浅色主题" });
    const { token } = qa.grants.open(session.id, "theme");
    expect(await qa.operations.call(token, auth, { operationId: "read-theme", tool: "get_my_theme", arguments: {} })).toMatchObject({ status: "succeeded", result: { theme: "dark" } });
    await settings.patchSettings({ language: "en-US" });
    expect(await settings.getSettings()).toMatchObject({ themeStored: false });
    const set = { operationId: "set-theme", tool: "update_my_theme", arguments: { theme: "light", expectedTheme: "dark" } };
    await expect(qa.operations.call(token, auth, { ...set, arguments: { ...set.arguments, language: "zh-CN" } })).rejects.toMatchObject({ status: 400 });
    await expect(qa.operations.call(token, auth, { ...set, arguments: { ...set.arguments, theme: "system" } })).rejects.toMatchObject({ status: 400 });
    const saved = await qa.operations.call(token, auth, set);
    expect(saved).toMatchObject({ status: "succeeded", result: { theme: "light" } });
    expect(await settings.getSettings()).toMatchObject({ themeStored: true, settings: { theme: "light", language: "en-US" } });
    await expect(settings.patchSettings({ theme: "dark", expectedTheme: null })).rejects.toMatchObject({ status: 409, code: "SETTINGS_THEME_CONFLICT" });
    expect(await qa.operations.call(token, auth, { ...set, operationId: "stale-theme" })).toMatchObject({ status: "failed", error: { code: "SETTINGS_THEME_CONFLICT" } });
    await settings.patchSettings({ theme: "dark" });
    expect(await qa.operations.call(token, auth, set)).toEqual(saved);
    expect(await settings.getSettings()).toMatchObject({ settings: { theme: "dark", language: "en-US" } });
  } finally { await qa.close(); }
});

it("减少动效默认沿用系统，聊天与设置共享开关，过期回执与重放不覆盖新值", async () => {
  const qa = await createWorkbenchFixture();
  const settings = new SettingsService(qa.store);
  try {
    await qa.store.writeSection("settings", { theme: "light", language: "en-US", shortcutHints: false });
    const session = qa.state.create({ modelId: "qa" });
    qa.state.begin(session.id, { turnId: "motion", revision: 0, message: "帮我开启减少动效" });
    const { token } = qa.grants.open(session.id, "motion");
    const read = { operationId: "read-motion", tool: "get_my_motion_preference", arguments: {} };
    expect(await qa.operations.call(token, auth, read)).toMatchObject({ status: "succeeded", result: { reduceMotion: false } });
    const update = { operationId: "set-motion", tool: "update_my_motion_preference", arguments: { reduceMotion: true, expectedReduceMotion: false } };
    await expect(qa.operations.call(token, auth, { ...update, arguments: { ...update.arguments, reduceMotion: "true" } })).rejects.toMatchObject({ status: 400 });
    const saved = await qa.operations.call(token, auth, update);
    expect(saved).toMatchObject({ status: "succeeded", result: { reduceMotion: true } });
    expect(await settings.getSettings()).toMatchObject({ settings: { reduceMotion: true, theme: "light", language: "en-US", shortcutHints: false } });
    expect(await qa.operations.call(token, auth, { ...update, operationId: "stale-motion" })).toMatchObject({ status: "failed", error: { code: "SETTINGS_MOTION_CONFLICT" } });
    await settings.patchSettings({ reduceMotion: false });
    expect(await qa.operations.call(token, auth, update)).toEqual(saved);
    expect(await qa.operations.call(token, auth, { ...read, operationId: "read-motion-again" })).toMatchObject({ status: "succeeded", result: { reduceMotion: false } });
  } finally { await qa.close(); }
});

it("主对话读写界面语言，兼容旧值并保留其他偏好", async () => {
  const qa = await createWorkbenchFixture();
  const settings = new SettingsService(qa.store);
  try {
    await qa.store.writeSection("settings", { language: "en", theme: "light", reduceMotion: true });
    const session = qa.state.create({ modelId: "qa" });
    qa.state.begin(session.id, { turnId: "language", revision: 0, message: "把工作台界面改成中文" });
    const { token } = qa.grants.open(session.id, "language");
    const read = { operationId: "read-language", tool: "get_my_interface_language", arguments: {} };
    expect(await qa.operations.call(token, auth, read)).toMatchObject({ status: "succeeded", result: { language: "en-US" } });
    const write = { operationId: "set-language", tool: "update_my_interface_language", arguments: { language: "zh-CN", expectedLanguage: "en-US" } };
    await expect(qa.operations.call(token, auth, { ...write, arguments: { ...write.arguments, language: "fr-FR" } })).rejects.toMatchObject({ status: 400 });
    const saved = await qa.operations.call(token, auth, write);
    expect(saved).toMatchObject({ status: "succeeded", result: { language: "zh-CN" } });
    expect(await qa.operations.call(token, auth, { ...write, operationId: "stale-language" })).toMatchObject({ status: "failed", error: { code: "SETTINGS_LANGUAGE_CONFLICT" } });
    await settings.patchSettings({ language: "en-US", expectedLanguage: "zh-CN" });
    expect(await qa.operations.call(token, auth, write)).toEqual(saved);
    expect(await settings.getSettings()).toMatchObject({ settings: { language: "en-US", theme: "light", reduceMotion: true } });
  } finally { await qa.close(); }
});
