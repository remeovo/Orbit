import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import { useWorkbench } from "./use-workbench";
import { agentBuilderApi } from "../../api/agent-builder";
import { workbenchApi as api } from "../../api/workbench";
const runtime = vi.hoisted(() => ({ values: [] as unknown[], refs: [] as Array<{ current: unknown }>, cursor: 0, refCursor: 0, effects: [] as Array<() => void | (() => void)>, view: undefined as WorkbenchSessionView | undefined }));
const session: WorkbenchSessionView = { id: "s", type: "workbench", title: "主任务", modelId: "qa", revision: 0, lifecycle: "active", createdAt: 1, updatedAt: 1, turns: [], tasks: [], resources: [], operations: [], history: { totalTurns: 0 }, lastSequence: 1 };
const state = vi.hoisted(() => ({ create: vi.fn(), reload: vi.fn(), select: vi.fn(), stop: vi.fn() }));
vi.mock("react", () => ({
  useState: (initial: unknown) => { const index = runtime.cursor++; if (!(index in runtime.values)) runtime.values[index] = typeof initial === "function" ? initial() : initial; return [runtime.values[index], (next: unknown) => { runtime.values[index] = typeof next === "function" ? next(runtime.values[index]) : next; }]; },
  useRef: (initial: unknown) => runtime.refs[runtime.refCursor++] ??= { current: initial },
  useEffect: (effect: () => void | (() => void)) => { runtime.effects.push(effect); },
}));
vi.mock("./use-workbench-session", () => ({ useWorkbenchSession: () => ({ session: runtime.view, loading: false, error: "", ...state }) }));
vi.mock("../../api/workbench", () => ({ workbenchApi: { list: vi.fn(), send: vi.fn(), turn: vi.fn(), uploadFile: vi.fn() } }));
vi.mock("../../api/agent-builder", () => ({ agentBuilderApi: { catalog: vi.fn(async () => ({ models: [], skills: [] })) } }));
const storage = new Map<string, string>();
let cleanup: (() => void) | undefined;
function render(onChanged = async () => {}) { runtime.cursor = 0; runtime.refCursor = 0; runtime.effects = []; return useWorkbench(onChanged); }
beforeEach(() => {
  vi.resetAllMocks(); runtime.values = []; runtime.refs = []; runtime.view = session; storage.clear(); storage.set("orbit:workbench-session", "s"); cleanup = undefined;
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  vi.mocked(agentBuilderApi.catalog).mockResolvedValue({ models: [{ reference: "qa", name: "QA" }], skills: [] });
  vi.mocked(api.list).mockResolvedValue({ items: [] }); state.create.mockResolvedValue(session); state.reload.mockResolvedValue(undefined);
});
afterEach(() => { cleanup?.(); vi.unstubAllGlobals(); });
it("新请求携带稳定回合 ID，响应丢失后只查询原回合，不重发模型请求", async () => {
  render().setDraft("创建译者");
  vi.mocked(api.send).mockRejectedValue(new Error("network lost"));
  vi.mocked(api.turn).mockResolvedValue({ id: "t", sessionId: "s", ordinal: 1, baseRevision: 0, requestFingerprint: "h", message: "创建译者", modelId: "qa", status: "running", startedAt: 1 });
  await render().send();
  expect(api.send).toHaveBeenCalledOnce(); expect(api.turn).toHaveBeenCalledWith("s", expect.any(String));
  expect(render().uncertain).toBe(false); expect(render().draft).toBe(""); expect(state.reload).toHaveBeenCalled();
});
it("无法确认提交状态时锁住再次发送，明确不存在后保留输入，允许用户主动重试", async () => {
  render().setDraft("修改偏好"); vi.mocked(api.send).mockRejectedValue(new Error("offline")); vi.mocked(api.turn).mockRejectedValue(new Error("offline"));
  await render().send(); expect(render().uncertain).toBe(true);
  await render().send(); expect(api.send).toHaveBeenCalledOnce(); expect(render().draft).toBe("修改偏好");
  vi.mocked(api.turn).mockRejectedValue({ status: 404 }); await render().refresh();
  expect(render().uncertain).toBe(false); expect(render().draft).toBe("修改偏好");
  const originalId = vi.mocked(api.send).mock.calls[0]![1].turnId;
  vi.mocked(api.send).mockResolvedValue({ turn: {} as never, replayed: false });
  await render().send(); expect(vi.mocked(api.send).mock.calls[1]![1].turnId).toBe(originalId);
});
it("恢复会话还未读到内容时不能新建替代会话；方案脏状态阻止切换", async () => {
  storage.set("orbit:workbench-session", "stored"); runtime.view = undefined;
  await render().refresh(); await expect(render().ensureSession()).rejects.toThrow("会话仍在读取"); render().setDraft("创建"); await render().send(); expect(api.send).not.toHaveBeenCalled(); expect(state.create).not.toHaveBeenCalled();
  runtime.view = session; render().setDesignDirty(true); render().select("other");
  expect(render().id).toBe("stored"); expect(render().error).toContain("手工修改");
});
it("没有可用模型时不创建会话；切换回会话保留各自输入", async () => {
  runtime.view = undefined; storage.clear();
  vi.mocked(agentBuilderApi.catalog).mockResolvedValue({ models: [], skills: [] });
  await render().refresh();
  render().setDraft("设计一个助手"); await render().send(); expect(state.create).not.toHaveBeenCalled(); expect(render().error).toContain("模型配置");
  runtime.view = session; render().select("s"); render().setDraft("会话A输入"); render().select("other"); runtime.view = { ...session, id: "other" };
  expect(render().draft).toBe(""); render().setDraft("会话B输入"); runtime.view = session; render().select("s");
  expect(render().draft).toBe("会话A输入");
});

it("创建主会话时自动使用 Runtime 默认模型，已有会话不受默认模型变化影响", async () => {
  runtime.view = undefined; storage.clear();
  vi.mocked(agentBuilderApi.catalog).mockResolvedValue({ defaultModel: "preferred", models: [{ reference: "qa", name: "QA" }, { reference: "preferred", name: "默认" }], skills: [] });
  await render().refresh();
  render().setDraft("你好");
  await render().send();
  expect(state.create).toHaveBeenCalledOnce();
  expect(state.create).toHaveBeenCalledWith({ modelId: "preferred", title: "你好" });
  runtime.view = session;
  render().setDraft("继续");
  await render().send();
  expect(state.create).toHaveBeenCalledOnce();
  expect(api.send).toHaveBeenLastCalledWith("s", expect.objectContaining({ message: "继续" }));
});

it("附件先创建独立主会话且不发送模型请求，保留输入；有未保存方案时禁止发送或创建附件会话", async () => {
  runtime.view = undefined; storage.clear();
  await render().refresh(); render().setDraft("上传后再设计");
  expect(await render().ensureSession()).toBe("s");
  expect(state.create).toHaveBeenCalledWith({ modelId: "qa", title: "Skill 附件" }); expect(api.send).not.toHaveBeenCalled();
  expect(render().draft).toBe("上传后再设计");
  render().setDesignDirty(true);
  await expect(render().ensureSession()).rejects.toThrow("保存方案");
  expect(await render().send()).toBe(false); expect(api.send).not.toHaveBeenCalled();
});
it("新会话附件回调按实际归属追加引用，上传期间新输入和其他会话输入不会被覆盖", async () => {
  runtime.view = undefined; storage.clear(); await render().refresh(); render().setDraft("上传前输入");
  const original = render(); await original.ensureSession();
  render().setDraft("上传中补充的输入");
  original.attachToDraft({ id: "attachment", sessionId: "s", name: "skill.json" } as never);
  expect(render().draft).toContain("上传中补充的输入"); expect(render().draft).toContain("attachment");
  render().select("other"); render().setDraft("另一个会话");
  original.attachToDraft({ id: "late", sessionId: "s", name: "late.json" } as never);
  expect(render().draft).toBe("另一个会话");
});

it("同一个技能资源安装或卸载后按成功操作重新刷新目录，不只依赖资源ID变化", async () => {
  const changed = vi.fn(async () => {});
  runtime.view = { ...session, resources: [{ type: "skill", id: "qa", versionId: "1.0.0" }] };
  render(changed); runtime.effects.at(-1)!(); expect(changed).toHaveBeenCalledTimes(1);
  runtime.view = { ...runtime.view, operations: [{ id: "install", tool: "install_skill", status: "succeeded", resources: runtime.view.resources } as never], lastSequence: 2 };
  render(changed); runtime.effects.at(-1)!(); expect(changed).toHaveBeenCalledTimes(2);
  render(changed); runtime.effects.at(-1)!(); expect(changed).toHaveBeenCalledTimes(2);
});

it("打开已翻页的主会话后，保留目录中已加载的对话", async () => {
  const older = { ...session, id: "older", title: "旧对话" };
  vi.mocked(api.list).mockResolvedValueOnce({ items: [session], nextCursor: "older-page" })
    .mockResolvedValueOnce({ items: [older] }).mockResolvedValue({ items: [session], nextCursor: "older-page" });
  await render().refreshSessions();
  await render().refreshSessions(true);
  render().select(older.id);
  runtime.view = { ...older, turns: [{ id: "t", sessionId: older.id, ordinal: 1, baseRevision: 0,
    requestFingerprint: "h", message: "已有对话", modelId: "qa", status: "succeeded", startedAt: 1 }] };
  render();
  runtime.effects.at(-1)!();
  await Promise.resolve();
  expect(render().sessions.map(item => item.id)).toEqual(["s", "older"]);
});

it("打开历史会话显示绑定模型，返回新会话立即恢复新会话的选择", () => {
  const workbench = render();
  workbench.setModelId("new-model");
  expect(render().modelId).toBe("qa");
  render().select("other");
  expect(render().modelId).toBe("");
  runtime.view = { ...session, id: "other", modelId: "other-model" };
  expect(render().modelId).toBe("other-model");
  render().reset();
  expect(render().modelId).toBe("new-model");
});


it("长文本转为原件上传，发送失败保留原稿，确认发送后清除草稿", async () => {
  const text = "长文".repeat(2100);
  render().setDraft(text);
  vi.mocked(api.uploadFile).mockRejectedValueOnce(new Error("upload offline"));
  expect(await render().send()).toBe(false);
  expect(render().draft).toBe(text);
  expect(api.send).not.toHaveBeenCalled();
  vi.mocked(api.uploadFile).mockResolvedValue({ id: "attachment", name: "消息原文.txt", kind: "text", mediaType: "text/plain", bytes: 12600 });
  vi.mocked(api.send).mockResolvedValue({ turn: {} as never, replayed: false });
  expect(await render().send()).toBe(true);
  expect(await vi.mocked(api.uploadFile).mock.calls.at(-1)?.[1].text()).toBe(text);
  expect(api.send).toHaveBeenCalledWith("s", expect.objectContaining({ fileIds: ["attachment"], message: "请查看这条消息的附件。" }));
  expect(render().draft).toBe("");
});

it("发起空间 CSV 时只提交空间选择，保留待发的消息附件", async () => {
  const file = new File(["清单"], "需求.txt", { type: "text/plain" });
  render().addDraftFiles([file]);
  render().setDraft("汇总本轮 CSV");
  const spaceRun = { versionId: "fixed", inputIds: ["space-csv"] };
  vi.mocked(api.send).mockResolvedValue({ turn: {} as never, replayed: false });
  expect(await render().send(undefined, { spaceRun })).toBe(true);
  expect(api.send).toHaveBeenCalledWith("s", expect.objectContaining({ message: "汇总本轮 CSV", spaceRun }));
  expect(vi.mocked(api.send).mock.calls[0]?.[1].fileIds).toBeUndefined();
  expect(api.uploadFile).not.toHaveBeenCalled();
  expect(render().draftFiles).toEqual([file]);
});
