import { beforeEach, expect, it, vi } from "vitest";
import { useChat } from "./use-chat";
import { createSession, fetchSession, sendSessionMessageStream, type SessionDetail } from "../../../api/index";

const hooks = vi.hoisted(() => ({ values: [] as unknown[], refs: [] as Array<{ current: unknown }>, cursor: 0, refCursor: 0, effects: [] as Array<() => unknown> }));
vi.mock("react", () => ({
  useState: (initial: unknown) => { const i=hooks.cursor++;if (!(i in hooks.values)) hooks.values[i]=typeof initial === "function" ? initial() : initial;return [hooks.values[i], (next: unknown) => { hooks.values[i]=typeof next === "function" ? next(hooks.values[i]) : next; }]; },
  useRef: (initial: unknown) => hooks.refs[hooks.refCursor++] ??= { current: initial },
  useMemo: (read: () => unknown) => read(), useEffect: (effect: () => unknown) => { hooks.effects.push(effect); },
}));
vi.mock("../../../api/index", async original => ({ ...await original<typeof import("../../../api/index")>(), fetchSession: vi.fn(), fetchSessions: vi.fn().mockResolvedValue([]), createSession: vi.fn(), sendSessionMessageStream: vi.fn() }));
const session: SessionDetail = { id: "history", agent: { id: "bound", name: "历史会话角色", skills: [] }, createdAt: 1, updatedAt: 1, rounds: 0, messageCount: 0, busy: false, messages: [] };
const report = vi.fn();
function render() { hooks.cursor=0;hooks.refCursor=0;hooks.effects=[];return useChat(vi.fn(), report); }
async function settle() { for (let i=0;i<12;i++) await Promise.resolve(); }
async function open(id: string) {
  render().selectSession(id);render();
  hooks.effects[3]();await settle();
}
beforeEach(() => { hooks.values=[];hooks.refs=[];vi.clearAllMocks();vi.mocked(fetchSession).mockResolvedValue(session); });

it("从列表打开历史，发送绑定角色而不是其他页面当前选中的 Agent", async () => {
  await open("history");
  expect(render().activeSession?.id).toBe("history");
  render().setDraft("继续翻译");
  await render().handleSend({ preventDefault: vi.fn() } as never);
  expect(sendSessionMessageStream).toHaveBeenCalledWith("history", "继续翻译", expect.any(Function), session.agent, expect.any(AbortSignal));
});
it("停止会中断真实请求，保留当前收到的文本并允许下一轮", async () => {
  await open("history");render().setDraft("一个长任务");
  vi.mocked(sendSessionMessageStream).mockImplementation(async (_id, _message, emit, _agent, signal) => {
    emit({ type: "message.delta", data: { delta: "已生成部分" } });
    await new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }));
  });
  const pending=render().handleSend({ preventDefault: vi.fn() } as never);await settle();
  render().stop();await pending;
  expect(render().activeSession?.messages.at(-1)?.content).toBe("已生成部分");
  expect(render().notice).toContain("已停止");expect(render().isBusy).toBe(false);
});
it("历史请求晚返回，不能覆盖后选会话；晚到错误也不污染新页面", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(fetchSession).mockReturnValueOnce(new Promise((_resolve, fail) => { reject=fail; })).mockResolvedValueOnce({ ...session,id:"new-history" });
  await open("history");await open("new-history");
  reject(new Error("old request failed"));await settle();
  expect(render().activeSession?.id).toBe("new-history");
  expect(report).not.toHaveBeenCalledWith("old request failed");
});

it("模型报错后移除空等待占位，保留问题供重试", async () => {
  await open("history");render().setDraft("请翻译");
  vi.mocked(sendSessionMessageStream).mockRejectedValueOnce(new Error("model unavailable"));
  await render().handleSend({ preventDefault: vi.fn() } as never);
  expect(render().activeSession?.messages).toEqual([{ role: "user", content: "请翻译" }]);
  expect(render().draft).toBe("请翻译");
  expect(render().isBusy).toBe(false);
});

it("首页首次发送才创建默认会话，失败时保留未发送的问题", async () => {
  render().setDraft("新会话问题");
  vi.mocked(createSession).mockRejectedValueOnce(new Error("offline"));
  await render().sendDraft();
  expect(render().draft).toBe("新会话问题");
  expect(sendSessionMessageStream).not.toHaveBeenCalled();

  vi.mocked(createSession).mockResolvedValueOnce({ ...session, agent: null });
  vi.mocked(sendSessionMessageStream).mockResolvedValueOnce(undefined);
  await render().sendDraft();
  expect(createSession).toHaveBeenLastCalledWith(null);
  expect(sendSessionMessageStream).toHaveBeenCalledWith(session.id, "新会话问题", expect.any(Function), null, expect.any(AbortSignal));
  expect(render().activeSessionId).toBe(session.id);
  expect(render().draft).toBe("");
});
