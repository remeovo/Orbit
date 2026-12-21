import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkbenchSessionView, WorkbenchTurn } from "@orbit/runtime-contracts";
import { useWorkbenchSession } from "./use-workbench-session";
import { workbenchApi as api } from "../../api/workbench";

const state = vi.hoisted(() => ({ values: [] as unknown[], refs: [] as Array<{ current: unknown }>, cursor: 0, refCursor: 0, effect: undefined as undefined | (() => () => void) }));
vi.mock("react", () => ({
  useState: (initial: unknown) => { const i = state.cursor++; if (!(i in state.values)) state.values[i] = initial; return [state.values[i], (next: unknown) => { state.values[i] = typeof next === "function" ? next(state.values[i]) : next; }]; },
  useRef: (initial: unknown) => state.refs[state.refCursor++] ??= { current: initial },
  useEffect: (effect: () => () => void) => { state.effect = effect; },
}));
vi.mock("../../api/workbench", () => ({ workbenchApi: { get: vi.fn(), create: vi.fn(), history: vi.fn(), events: vi.fn(), cancel: vi.fn(), lifecycle: vi.fn() } }));
const base: WorkbenchSessionView = { id: "one", type: "workbench", title: "主任务", modelId: "qa", revision: 0, lifecycle: "active", createdAt: 1, updatedAt: 1, turns: [], tasks: [], resources: [], operations: [], history: { totalTurns: 0 }, lastSequence: 1 };
const turn = (ordinal: number): WorkbenchTurn => ({ id: `t${ordinal}`, sessionId: "one", ordinal, baseRevision: 0, requestFingerprint: "hash", message: `问题${ordinal}`, reply: `回答${ordinal}`, modelId: "qa", status: "succeeded", startedAt: ordinal });
let cleanup: (() => void) | undefined;
function render() { state.cursor = 0; state.refCursor = 0; return useWorkbenchSession(); }
beforeEach(() => { vi.resetAllMocks(); state.values = []; state.refs = []; cleanup = undefined; render(); cleanup = state.effect?.(); vi.mocked(api.get).mockResolvedValue(base); });
afterEach(() => { cleanup?.(); });

it("显式选择主会话，切换与卸载后的旧响应不能覆盖新会话", async () => {
  let resolve!: (view: WorkbenchSessionView) => void;
  vi.mocked(api.get).mockImplementationOnce(() => new Promise(done => { resolve = done; })).mockResolvedValue({ ...base, id: "two" });
  const first = render().select("one");
  await render().select("two"); resolve(base); await first;
  expect(render().session?.id).toBe("two");
  const pending = render().select("one"); cleanup?.(); await pending;
  expect(render().session).toBeUndefined();
  expect(api.create).not.toHaveBeenCalled(); expect(api.cancel).not.toHaveBeenCalled();
});
it("完整回合分页去重，刷新保留已读旧回合，较晚到达的旧快照不会倒退", async () => {
  const latest = { ...base, turns: [turn(3), turn(4)], history: { totalTurns: 4, nextBefore: 3 }, lastSequence: 9, revision: 4 };
  vi.mocked(api.get).mockResolvedValue(latest); await render().select("one");
  vi.mocked(api.history).mockResolvedValue({ items: [turn(1), turn(2)], totalTurns: 4 });
  await render().loadEarlier(); expect(render().session?.turns.map(item => item.ordinal)).toEqual([1, 2, 3, 4]);
  await render().reload(); expect(render().session?.turns).toHaveLength(4); expect(render().session?.history.nextBefore).toBeUndefined();
  vi.mocked(api.get).mockResolvedValue(base); await render().reload(); expect(render().session?.revision).toBe(4);
  await render().loadEarlier(); expect(api.history).toHaveBeenCalledOnce();
});
it("多页回放严格校验会话和事件序号，只查询权威状态，不重发模型或写操作", async () => {
  await render().select("one");
  vi.mocked(api.events).mockResolvedValueOnce({ items: [{ type: "session.updated", sessionId: "one", sequence: 2, at: 1, session: base }], nextAfter: 2, lastSequence: 3 })
    .mockResolvedValueOnce({ items: [{ type: "session.updated", sessionId: "one", sequence: 3, at: 1, session: base }], lastSequence: 3 });
  vi.mocked(api.get).mockResolvedValue({ ...base, revision: 2, lastSequence: 3 });
  await render().replay(); expect(api.events).toHaveBeenNthCalledWith(1, "one", 1); expect(api.events).toHaveBeenNthCalledWith(2, "one", 2);
  expect(render().session?.lastSequence).toBe(3);
  expect(api.create).not.toHaveBeenCalled(); expect(api.cancel).not.toHaveBeenCalled(); expect(api.lifecycle).not.toHaveBeenCalled();
});
it.each(["cross-session", "gap", "empty"])("回放异常 %s 保留已有投影，错误可见", async kind => {
  await render().select("one");
  vi.mocked(api.events).mockResolvedValue({ items: kind === "empty" ? [] : [{ type: "session.updated", sessionId: kind === "cross-session" ? "other" : "one", sequence: kind === "gap" ? 3 : 2, at: 1, session: base }], lastSequence: 3, nextAfter: 2 });
  await render().replay(); expect(render().error).not.toBe(""); expect(render().session).toEqual(base); expect(api.get).toHaveBeenCalledOnce();
});
it("停止先请求服务端再查询，已完成回合不重复取消；删除只清理当前主会话", async () => {
  vi.mocked(api.get).mockResolvedValue({ ...base, turns: [{ ...turn(1), status: "running", reply: undefined }] });
  await render().select("one");
  vi.mocked(api.get).mockResolvedValue({ ...base, turns: [{ ...turn(1), status: "cancelled" }], lastSequence: 3, revision: 1 });
  await render().stop(); expect(api.cancel).toHaveBeenCalledWith("one", "t1"); expect(render().session?.turns[0]?.status).toBe("cancelled");
  await render().stop(); expect(api.cancel).toHaveBeenCalledOnce();
  vi.mocked(api.lifecycle).mockResolvedValue({ ...base, lifecycle: "deleted" });
  await render().changeLifecycle("deleted"); expect(render().session).toBeUndefined();
});
it("恢复查询失败保留原投影，冲突不自动重试写入", async () => {
  await render().select("one"); vi.mocked(api.lifecycle).mockRejectedValue({ code: "WORKBENCH_CONFLICT", status: 409 });
  await render().changeLifecycle("archived"); expect(render().session).toEqual(base); expect(render().error).not.toBe(""); expect(api.lifecycle).toHaveBeenCalledOnce();
});
