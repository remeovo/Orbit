import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentBuilder } from "./use-agent-builder";
import { agentBuilderApi as api, type AgentBuilderSession } from "../../api/agent-builder";
import type { AgentBuilderTurn } from "@orbit/runtime-contracts";
const state = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0, refs: [] as Array<{ current: unknown }>, refCursor: 0, effect: undefined as undefined | (() => () => void) }));
vi.mock("react", () => ({
  useState: (initial: unknown) => { const index = state.cursor++; if (!(index in state.values)) state.values[index] = initial; return [state.values[index], (value: unknown) => { state.values[index] = typeof value === "function" ? value(state.values[index]) : value; }]; },
  useRef: (value: unknown) => { const index = state.refCursor++; return state.refs[index] ??= { current: value }; },
  useEffect: (effect: () => () => void) => { state.effect = effect; },
}));
vi.mock("../../api/agent-builder", () => ({ agentBuilderApi: { profile: vi.fn(), adoptProfile: vi.fn(), catalog: vi.fn(), list: vi.fn(), get: vi.fn(), create: vi.fn(), plan: vi.fn(), undo: vi.fn(), apply: vi.fn(), turn: vi.fn(), cancel: vi.fn(), history: vi.fn() } }));
vi.mock("../../api/agents", () => ({ fetchAgents: vi.fn() }));
const profile = { identity: { id: "orbit-builder" as const, version: "1.0.0", contentHash: "a".repeat(64) }, skill: { id: "agent-authoring" as const, version: "1.1.0", contentHash: "b".repeat(64) }, fingerprint: "c".repeat(64) };
const plan = { name: "翻译", description: "", systemPrompt: "翻译英文", preferences: "简洁", modelId: "qa", skillIds: [] };
const session: AgentBuilderSession = { id: "s1", title: "翻译", revision: 0, modelId: "qa", plan, messages: [], operations: [], agentId: "a1", createdAt: 1, updatedAt: 1 };
const running: AgentBuilderTurn = { id: "one", sessionId: "s1", modelId: "qa", requestFingerprint: "a".repeat(64), baseRevision: 0, status: "running", startedAt: 1 };
const succeeded: AgentBuilderTurn = { ...running, status: "succeeded", finishedAt: 2, committedRevision: 1 };
const failed: AgentBuilderTurn = { ...running, status: "failed", finishedAt: 2, error: { code: "BUILDER_MODEL_FAILED", message: "模型失败，原方案保留" } };
const cancelled: AgentBuilderTurn = { ...failed, status: "cancelled", error: { code: "BUILDER_CANCELLED", message: "本轮已停止" } };
const storage = new Map<string, string>();
let cleanup: (() => void) | undefined;
function render() { state.cursor = 0; state.refCursor = 0; return useAgentBuilder(); }
const settle = async () => { for (let i = 0; i < 25; i++) await Promise.resolve(); };
async function mount() { render(); cleanup = state.effect!(); await settle(); }
beforeEach(() => {
  state.values = []; state.refs = []; vi.resetAllMocks(); storage.clear();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  vi.mocked(api.profile).mockResolvedValue(profile);
  vi.mocked(api.catalog).mockResolvedValue({ models: [{ reference: "qa", name: "QA" }], skills: [] });
  vi.mocked(api.list).mockResolvedValue([{ ...session }]); vi.mocked(api.create).mockResolvedValue(session); vi.mocked(api.get).mockResolvedValue(session);
});
afterEach(() => { cleanup?.(); cleanup = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });
it("首条消息只创建一次会话，成功终态后清空输入，浏览器只保留标识", async () => {
  await mount(); render().setModelId("qa"); render().setInput("翻译助手");
  vi.mocked(api.turn).mockImplementation(async (_s, _m, _i, _id, _signal, emit) => {
    emit({ type: "turn", turn: running }); emit({ type: "text", delta: "设计中" });
    emit({ type: "session", session: { ...session, revision: 1, turns: [succeeded] } });
  });
  const hook = render(); await Promise.all([hook.send(), hook.send()]);
  expect(api.create).toHaveBeenCalledOnce(); expect(api.turn).toHaveBeenCalledOnce();
  expect(render().turn?.status).toBe("succeeded"); expect(render().input).toBe(""); expect(render().busy).toBe(false);
  expect([...storage.values()]).toEqual(["s1"]);
});
it("刷新恢复运行中的会话并查询终态，不重新发送模型请求", async () => {
  vi.useFakeTimers(); storage.set("orbit:builder-session:new", "s1");
  vi.mocked(api.get).mockResolvedValueOnce({ ...session, turns: [running] }).mockResolvedValue({ ...session, revision: 1, turns: [succeeded] });
  await mount(); expect(render().busy).toBe(true); expect(render().turn?.status).toBe("running");
  render().setInput("不能重复发送"); await render().send(); expect(api.turn).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1001); expect(render().turn?.status).toBe("succeeded"); expect(render().busy).toBe(false);
  expect(api.create).not.toHaveBeenCalled(); expect(api.turn).not.toHaveBeenCalled();
});
it("失败流查询权威状态，保留输入，主动重试生成新 turnId", async () => {
  await mount(); await render().select("s1"); render().setInput("只改偏好");
  vi.mocked(api.get).mockResolvedValue({ ...session, turns: [failed] });
  vi.mocked(api.turn).mockImplementation(async (_s, _m, _i, _id, _signal, emit) => { emit({ type: "text", delta: "未完成" }); emit({ type: "error", message: "失败" }); });
  await render().send(); expect(render().input).toBe("只改偏好"); expect(render().reply).toBe(""); expect(render().turn?.status).toBe("failed");
  expect(render().session?.revision).toBe(0); expect(render().busy).toBe(false);
  await render().send();
  expect(api.turn).toHaveBeenCalledTimes(2); expect(vi.mocked(api.turn).mock.calls[0]![3]).not.toBe(vi.mocked(api.turn).mock.calls[1]![3]);
});
it("停止恢复的运行回合使用服务端接口，取消后允许继续且不应用半轮方案", async () => {
  vi.useFakeTimers(); storage.set("orbit:builder-session:new", "s1");
  vi.mocked(api.get).mockResolvedValue({ ...session, turns: [running] });
  await mount();
  vi.mocked(api.get).mockResolvedValueOnce({ ...session, turns: [running] }).mockResolvedValue({ ...session, turns: [cancelled] });
  vi.mocked(api.cancel).mockResolvedValue(cancelled);
  await render().stop();
  expect(api.cancel).toHaveBeenCalledWith("s1", "one"); expect(render().turn?.status).toBe("cancelled"); expect(render().busy).toBe(false);
  expect(render().plan).toEqual(plan); expect(api.turn).not.toHaveBeenCalled();
});
it("结果丢失先查询，已提交的结果不误报失败或重复执行", async () => {
  await mount(); await render().select("s1"); render().setInput("只改偏好");
  vi.mocked(api.get).mockResolvedValue({ ...session, revision: 1, turns: [succeeded], plan: { ...plan, preferences: "正式" } });
  vi.mocked(api.turn).mockImplementation(async (_s, _m, _i, turnId) => {
    vi.mocked(api.get).mockResolvedValue({ ...session, revision: 1, turns: [{ ...succeeded, id: turnId }], plan: { ...plan, preferences: "正式" } });
    throw new Error("network lost after commit");
  });
  await render().send(); expect(render().turn?.status).toBe("succeeded"); expect(render().error).toBe("");
  expect(render().plan?.preferences).toBe("正式"); expect(render().input).toBe(""); expect(api.turn).toHaveBeenCalledOnce();
});
it("状态查询失败时锁住再次发送；恢复中断后保留输入并允许主动重试", async () => {
  vi.useFakeTimers(); await mount(); await render().select("s1"); render().setInput("改名");
  vi.mocked(api.turn).mockRejectedValue(new Error("network unavailable")); vi.mocked(api.get).mockRejectedValue(new Error("offline"));
  await render().send(); expect(render().recovering).toBe(true); expect(render().busy).toBe(true);
  await render().send(); expect(api.turn).toHaveBeenCalledOnce();
  vi.mocked(api.get).mockResolvedValue({ ...session, turns: [{ ...failed, status: "interrupted", error: { code: "BUILDER_INTERRUPTED", message: "已中断" } }] });
  await vi.advanceTimersByTimeAsync(1001);
  expect(render().busy).toBe(false); expect(render().input).toBe("改名"); expect(render().turn?.status).toBe("interrupted");
});
it("人工修改未保存时阻止刷新或发送覆盖；保存按最新 revision 应用卡片", async () => {
  await mount(); await render().select("s1"); render().setPlan({ ...plan, name: "手动" }); render().setInput("改名");
  await render().reload(); await render().send(); expect(api.turn).not.toHaveBeenCalled(); expect(api.get).toHaveBeenCalledTimes(1);
  vi.mocked(api.plan).mockResolvedValue({ ...session, revision: 1, plan: { ...plan, name: "手动" } });
  vi.mocked(api.apply).mockResolvedValue({ ...session, revision: 2, agentRevision: 0 });
  await render().apply(); expect(api.apply).toHaveBeenCalledWith(expect.objectContaining({ revision: 1 }));
});
it("关闭中止本机流，迟到响应不覆盖新实例；刷新旧成功会话不清空新输入", async () => {
  await mount(); await render().select("s1"); render().setInput("新输入");
  vi.mocked(api.get).mockResolvedValue({ ...session, revision: 1, turns: [succeeded] });
  await render().reload(); expect(render().input).toBe("新输入");
  let signal: AbortSignal | undefined;
  vi.mocked(api.turn).mockImplementation(async (_s, _m, _i, _id, provided) => { signal = provided; await new Promise((_resolve, reject) => provided.addEventListener("abort", () => reject(provided.reason), { once: true })); });
  const pending = render().send(); await settle(); cleanup?.(); await pending;
  expect(signal?.aborted).toBe(true);
});
it("旧查询迟到不能让已确认成功的回合退回运行中", async () => {
  vi.useFakeTimers(); storage.set("orbit:builder-session:new", "s1");
  vi.mocked(api.get).mockResolvedValue({ ...session, turns: [running] }); await mount();
  let late!: (value: AgentBuilderSession) => void;
  vi.mocked(api.get).mockImplementationOnce(() => new Promise(resolve => { late = resolve; })).mockResolvedValue({ ...session, revision: 1, turns: [succeeded] });
  const old = render().reload(); await settle(); await render().reload();
  expect(render().turn?.status).toBe("succeeded"); late({ ...session, turns: [running] }); await old;
  expect(render().turn?.status).toBe("succeeded"); expect(render().busy).toBe(false);
});
it("请求未被接受时保留冲突错误，不因查询到上个成功回合而误报成功", async () => {
  await mount(); await render().select("s1"); render().setInput("新需求");
  vi.mocked(api.turn).mockImplementation(async (_s, _m, _i, _id, _signal, emit) => { emit({ type: "error", code: "BUILDER_CONFLICT", message: "方案已更新" }); });
  vi.mocked(api.get).mockResolvedValue({ ...session, revision: 1, turns: [succeeded] });
  await render().send(); expect(render().input).toBe("新需求"); expect(render().error).toBe("方案已更新");
});
it("模型目录暂不可用仍能恢复会话并停止，刷新目录成功后解除加载错误", async () => {
  vi.useFakeTimers(); storage.set("orbit:builder-session:new", "s1");
  vi.mocked(api.catalog).mockRejectedValue(new Error("catalog offline"));
  vi.mocked(api.get).mockResolvedValue({ ...session, turns: [running] }); await mount();
  expect(render().turn?.status).toBe("running"); expect(render().error).not.toBe("");
  vi.mocked(api.cancel).mockResolvedValue(cancelled);
  vi.mocked(api.get).mockResolvedValueOnce({ ...session, turns: [running] }).mockResolvedValue({ ...session, turns: [cancelled] });
  await render().stop(); expect(api.cancel).toHaveBeenCalledWith("s1", "one");
  vi.mocked(api.catalog).mockResolvedValue({ models: [{ reference: "qa", name: "QA" }], skills: [] });
  await render().reload(); expect(render().error).toBe(cancelled.error?.message); expect(render().busy).toBe(false);
});
it("旧会话需要明确采用版本；确认保留输入与方案且不自动调用模型", async () => {
  const old = { ...session, messages: [{ id: "m1", role: "user" as const, content: "需求", at: 1 }, { id: "m2", role: "assistant" as const, content: "方案", at: 2 }] };
  vi.mocked(api.get).mockResolvedValue(old);
  await mount(); await render().select("s1"); render().setInput("后续修改");
  expect(render().needsProfileReview).toBe(true); await render().send(); expect(api.turn).not.toHaveBeenCalled();
  vi.mocked(api.adoptProfile).mockResolvedValue({ ...old, profile, revision: 1 });
  await render().acceptProfile();
  expect(api.adoptProfile).toHaveBeenCalledWith(old, profile.fingerprint); expect(render().needsProfileReview).toBe(false);
  expect(render().input).toBe("后续修改"); expect(render().plan).toEqual(plan); expect(api.turn).not.toHaveBeenCalled();
});
it("相同版本号而哈希变化需要确认，手动未保存和运行中不能升级", async () => {
  const pinned = { ...session, profile };
  const changed = { ...profile, skill: { ...profile.skill, contentHash: "d".repeat(64) }, fingerprint: "e".repeat(64) };
  vi.mocked(api.profile).mockResolvedValue(changed); vi.mocked(api.get).mockResolvedValue(pinned);
  await mount(); await render().select("s1"); expect(render().needsProfileReview).toBe(true);
  render().setPlan({ ...plan, preferences: "人工修改" }); await render().acceptProfile(); expect(api.adoptProfile).not.toHaveBeenCalled();
  render().discard(); vi.mocked(api.adoptProfile).mockRejectedValue({ code: "BUILDER_PROFILE_CHANGED", status: 409 });
  await render().acceptProfile(); expect(render().error).toContain("配置助手版本已变化"); expect(render().session?.profile).toEqual(profile);
  vi.mocked(api.get).mockResolvedValue({ ...pinned, turns: [running] }); await render().reload();
  await render().acceptProfile(); expect(api.adoptProfile).toHaveBeenCalledTimes(1); expect(api.turn).not.toHaveBeenCalled();
});
it("执行中发现版本变化时显示待确认版本，失败后保留输入，不自动重试", async () => {
  await mount(); await render().select("s1"); render().setInput("改名");
  const changed = { ...profile, skill: { ...profile.skill, version: "1.2.0" }, fingerprint: "f".repeat(64) };
  const rejected = { ...failed, profile: changed, error: { code: "BUILDER_PROFILE_CHANGED", message: "需要采用当前版本" } };
  vi.mocked(api.turn).mockImplementation(async (_s, _m, _i, _id, _signal, emit) => { emit({ type: "profile", profile: changed }); emit({ type: "turn", turn: rejected }); emit({ type: "error", code: rejected.error.code, message: rejected.error.message }); });
  vi.mocked(api.get).mockResolvedValue({ ...session, turns: [rejected] });
  await render().send(); expect(render().needsProfileReview).toBe(true); expect(render().availableProfile).toEqual(changed);
  expect(render().input).toBe("改名"); await render().send(); expect(api.turn).toHaveBeenCalledOnce();
});
it("版本目录故障不妨碍恢复会话和停止，错误可见", async () => {
  vi.useFakeTimers(); storage.set("orbit:builder-session:new", "s1");
  vi.mocked(api.profile).mockRejectedValue(new Error("profile offline")); vi.mocked(api.get).mockResolvedValue({ ...session, turns: [running] });
  await mount(); expect(render().busy).toBe(true); expect(render().profileError).toContain("无法读取助手版本");
  vi.mocked(api.get).mockResolvedValueOnce({ ...session, turns: [running] }).mockResolvedValue({ ...session, turns: [cancelled] });
  await render().stop(); expect(api.cancel).toHaveBeenCalledWith("s1", "one");
});
it("并发保存先读最新方案但保留本地和输入，显式合并后才以新 revision 保存", async () => {
  await mount(); await render().select("s1"); render().setInput("继续讨论"); render().setPlan({ ...plan, preferences: "本地偏好" });
  const latest = { ...session, revision: 1, plan: { ...plan, description: "远端说明" } };
  vi.mocked(api.get).mockResolvedValue(latest); vi.mocked(api.plan).mockRejectedValueOnce({ code: "BUILDER_CONFLICT" });
  expect(await render().savePlan()).toBe(false);
  expect(render().session?.revision).toBe(0); expect(render().plan?.preferences).toBe("本地偏好"); expect(render().input).toBe("继续讨论"); expect(render().conflict?.revision).toBe(1);
  await render().send(); await render().apply(); expect(api.turn).not.toHaveBeenCalled(); expect(api.apply).not.toHaveBeenCalled();
  render().resolveConflict({});
  expect(render().session?.revision).toBe(1); expect(render().plan).toEqual({ ...latest.plan, preferences: "本地偏好" }); expect(render().dirty).toBe(true);
  expect(api.plan).toHaveBeenCalledTimes(1); expect(render().input).toBe("继续讨论");
  const merged = render().plan!; vi.mocked(api.plan).mockResolvedValue({ ...latest, revision: 2, plan: merged });
  expect(await render().savePlan()).toBe(true); expect(api.plan).toHaveBeenLastCalledWith(latest, merged); expect(render().dirty).toBe(false);
});
it("同字段冲突未选择不能采用，采用最新必须显式且不会自动保存或应用", async () => {
  await mount(); await render().select("s1"); render().setPlan({ ...plan, name: "本地名称" });
  const latest = { ...session, revision: 1, plan: { ...plan, name: "远端名称" } }; vi.mocked(api.get).mockResolvedValue(latest);
  await render().checkConflict(); render().resolveConflict({}); expect(render().conflict).toEqual(latest); expect(render().plan?.name).toBe("本地名称");
  render().resolveConflict({ name: "local" }); expect(render().conflict).toBe(null); expect(render().plan?.name).toBe("本地名称"); expect(render().session?.revision).toBe(1);
  vi.mocked(api.get).mockResolvedValue({ ...latest, revision: 2, plan: { ...plan, name: "最新名称" } }); await render().checkConflict();
  render().resolveConflict({}, true); expect(render().plan?.name).toBe("最新名称"); expect(render().dirty).toBe(false); expect(api.plan).not.toHaveBeenCalled(); expect(api.apply).not.toHaveBeenCalled();
});
it("检查冲突的读取失败保留草稿，远端还在运行时不采用；再次变化仍检查 revision", async () => {
  await mount(); await render().select("s1"); render().setPlan({ ...plan, name: "本地名称" });
  vi.mocked(api.plan).mockRejectedValue({ code: "BUILDER_CONFLICT" }); vi.mocked(api.get).mockRejectedValue(new Error("offline"));
  await render().savePlan(); expect(render().plan?.name).toBe("本地名称"); expect(render().error).toContain("本地输入仍保留");
  const latest = { ...session, revision: 1, turns: [running], plan: { ...plan, name: "远端" } }; vi.mocked(api.get).mockResolvedValue(latest);
  await render().checkConflict(); render().resolveConflict({ name: "local" }); expect(render().session?.revision).toBe(0);
  vi.mocked(api.get).mockResolvedValue({ ...latest, turns: [succeeded] }); await render().checkConflict(); render().resolveConflict({ name: "local" });
  vi.mocked(api.get).mockResolvedValue({ ...latest, revision: 2, turns: [succeeded], plan: { ...plan, name: "再次修改" } });
  await render().savePlan(); expect(render().conflict?.revision).toBe(2); expect(render().plan?.name).toBe("本地名称");
});
it("已保存方案可显式撤销，脏草稿不能撤销；卡片保持单独保存", async () => {
  const after = { ...plan, name: "改名" };
  const change = { id: "plan-r1", kind: "ai" as const, revision: 1, at: 1, turnId: "t1", before: plan, after };
  const changed = { ...session, revision: 1, plan: after, planChanges: [change] }; vi.mocked(api.get).mockResolvedValue(changed);
  await mount(); await render().select("s1"); render().setPlan({ ...after, preferences: "手工" }); await render().undoPlan(change.id); expect(api.undo).not.toHaveBeenCalled();
  render().discard(); render().setInput("后续需求");
  vi.mocked(api.undo).mockResolvedValue({ ...changed, revision: 2, plan, planChanges: [...changed.planChanges, { id: "plan-r2", kind: "undo", revision: 2, at: 2, before: after, after: plan, revertedChangeId: change.id }] });
  await render().undoPlan(change.id); expect(api.undo).toHaveBeenCalledWith(changed, change.id); expect(render().plan).toEqual(plan); expect(render().input).toBe("后续需求"); expect(api.apply).not.toHaveBeenCalled(); expect(api.turn).not.toHaveBeenCalled();
});
it("应用前先保存成功但卡片冲突时保留已保存的 Session，不重复写方案", async () => {
  await mount(); await render().select("s1"); const edited = { ...plan, preferences: "手工" }; render().setPlan(edited);
  const saved = { ...session, revision: 1, plan: edited };
  vi.mocked(api.plan).mockResolvedValue(saved); vi.mocked(api.apply).mockRejectedValue({ code: "BUILDER_CONFLICT" }); vi.mocked(api.get).mockResolvedValue(saved);
  await render().apply(); expect(render().session).toEqual(saved); expect(render().dirty).toBe(false); expect(render().conflict).toBe(null);
  await render().apply(); expect(api.plan).toHaveBeenCalledOnce(); expect(api.apply).toHaveBeenLastCalledWith(saved);
});
it("明确不支持工具或上下文不足的规划模型不创建会话也不发请求，未知仍可尝试", async () => {
  for (const capabilities of [{ tools: "unsupported" as const, configuration: "ready" as const }, { tools: "supported" as const, configuration: "ready" as const, contextWindowTokens: 4096 }]) {
    vi.mocked(api.catalog).mockResolvedValue({ models: [{ reference: "qa", name: "QA", capabilities }], skills: [] });
    await mount(); render().setModelId("qa"); render().setInput("创建翻译");
    expect(render().modelBlockedReason).toBeTruthy(); await render().send(); expect(api.create).not.toHaveBeenCalled(); expect(api.turn).not.toHaveBeenCalled();
    cleanup?.(); state.values = []; state.refs = [];
  }
});
it("旧会话引用被替换或移出目录时阻断发送，不能静默用新修订", async () => {
  await mount(); await render().select("s1"); render().setInput("保留需求");
  vi.mocked(api.catalog).mockResolvedValue({ models: [{ reference: "new-revision", name: "QA 新修订" }], skills: [] });
  await render().reload(); expect(render().modelBlockedReason).toContain("不在目录");
  await render().send(); expect(api.turn).not.toHaveBeenCalled(); expect(render().input).toBe("保留需求"); expect(render().modelId).toBe("qa");
  render().setModelId("new-revision"); expect(render().modelBlockedReason).toBeUndefined();
});
it("运行统计按当前回合更新，不接受其他回合残留，失败查询仍保留已接收统计", async () => {
  const progress = { generation: { calls: 1, completedCalls: 0, knownUsageCalls: 0 }, summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 5000, contextWindowTokens: 16000 };
  await mount(); await render().select("s1"); render().setInput("创建翻译");
  vi.mocked(api.turn).mockImplementation(async (_s, _m, _i, turnId, _signal, emit) => {
    emit({ type: "turn", turn: { ...running, id: turnId } }); emit({ type: "progress", progress });
    expect(render().turn?.progress).toEqual(progress);
    vi.mocked(api.get).mockResolvedValue({ ...session, turns: [{ ...failed, id: turnId, progress }] }); emit({ type: "error", message: "失败" });
  });
  await render().send(); expect(render().turn?.progress).toEqual(progress); expect(render().input).toBe("创建翻译");
});
it("第二轮等待模型时不把上一轮操作和用量显示成本轮候选", async () => {
  const previousOperation = { tool: "update_agent_plan" as const, status: "succeeded" as const, detail: "上一轮改名", fields: ["name"] };
  const previous = { ...session, profile, revision: 1, operations: [previousOperation], turns: [{ ...succeeded, operations: [previousOperation] }] };
  vi.mocked(api.get).mockResolvedValue(previous);
  await mount(); await render().select("s1"); render().setInput("下一轮只改偏好");
  expect(render().operations).toEqual([previousOperation]);
  vi.mocked(api.turn).mockImplementation(async (_s, _m, _i, turnId, _signal, emit) => {
    expect(render().operations).toEqual([]); expect(render().turn).toBeNull();
    emit({ type: "turn", turn: { ...running, id: turnId, baseRevision: 1 } });
    expect(render().operations).toEqual([]); expect(render().turn?.progress).toBeUndefined();
    emit({ type: "session", session: { ...previous, revision: 2, operations: [], turns: [...previous.turns, { ...succeeded, id: turnId, baseRevision: 1, committedRevision: 2, operations: [] }] } });
  });
  await render().send(); expect(render().session?.revision).toBe(2); expect(render().operations).toEqual([]);
});
it("分页读取只合并更早原文，不覆盖当前方案；失败保留已有内容", async () => {
  const paged = { ...session, historyWindow: { totalMessages: 4, nextBeforeId: "m2" }, messages: [{ id: "m2", role: "user" as const, content: "近期", at: 2 }, { id: "m3", role: "assistant" as const, content: "近期回复", at: 3 }] };
  vi.mocked(api.get).mockResolvedValue(paged); await mount(); await render().select("s1");
  vi.mocked(api.history).mockResolvedValue({ totalMessages: 4, messages: [{ id: "m0", role: "user", content: "早期", at: 0 }, { id: "m1", role: "assistant", content: "早期回复", at: 1 }] });
  await render().loadOlder(); expect(render().session?.messages.map(message => message.id)).toEqual(["m0", "m1", "m2", "m3"]);
  expect(render().plan).toEqual(plan); expect(render().session?.historyWindow?.nextBeforeId).toBeUndefined();
});
it("归档会话可查看、不可发送或应用；切换活跃会话不受只读锁阻拦", async () => {
  vi.mocked(api.get).mockResolvedValue({ ...session, lifecycle: "archived" }); await mount(); await render().select("s1"); render().setInput("继续修改");
  expect(render().readOnly).toBe(true); await render().send(); await render().apply(); expect(api.turn).not.toHaveBeenCalled(); expect(api.apply).not.toHaveBeenCalled();
  vi.mocked(api.get).mockResolvedValue({ ...session, id: "active", lifecycle: "active" }); await render().select("active"); expect(render().readOnly).toBe(false);
});
