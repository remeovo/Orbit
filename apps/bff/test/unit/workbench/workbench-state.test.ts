import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
import { WorkbenchRepository } from "../../../src/workbench/workbench.repository.js";
import { WorkbenchStateService } from "../../../src/workbench/workbench-state.service.js";

const close: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of close.splice(0)) await cleanup(); });
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "orbit-workbench-state-"));
  const path = join(root, "workflows.sqlite");
  let db = new WorkflowDatabase({ workflowDatabasePath: path });
  const make = () => new WorkbenchStateService(new WorkbenchRepository(db));
  close.push(async () => { db.onModuleDestroy(); await rm(root, { recursive: true, force: true }); });
  return { get db() { return db; }, state: make(), restart() { db.onModuleDestroy(); db = new WorkflowDatabase({ workflowDatabasePath: path }); return make(); } };
}
it("回合幂等、修订冲突与资源结果原子记录，重复完成不能改写成功", async () => {
  const qa = await setup(), state = qa.state;
  const session = state.create({ modelId: "qa", title: "翻译" });
  const input = { turnId: "first", revision: 0, message: "创建译者" };
  const first = state.begin(session.id, input);
  expect(first.replayed).toBe(false);
  expect(state.begin(session.id, input)).toMatchObject({ replayed: true, turn: { id: "first" } });
  expect(() => state.begin(session.id, { ...input, message: "不同内容" })).toThrow(/重复/);
  expect(() => state.begin(session.id, { ...input, turnId: "second" })).toThrow();
  const task = state.createTask(session.id, "first", { id: "task-1", kind: "agent-design", goal: "设计译者" });
  expect(task.status).toBe("running");
  state.updateTask(session.id, "first", task.id, { status: "awaiting_user", question: "翻译方向？" });
  state.complete(session.id, "first", { reply: "请确认方向" });
  expect(() => state.complete(session.id, "first", { reply: "覆盖历史" })).toThrow();
  const second = state.begin(session.id, { turnId: "second", revision: state.get(session.id).revision, message: "英文译中文" });
  state.resumeTask(session.id, second.turn.id, task.id);
  state.updateTask(session.id, "second", task.id, { status: "succeeded", resources: [{ type: "agent", id: "card-1", revision: 1 }] });
  state.complete(session.id, "second", { reply: "方案完成" });
  const view = state.get(session.id);
  expect(view.tasks[0]).toMatchObject({ id: task.id, status: "succeeded", turnId: "second" });
  expect(view.resources).toEqual([{ type: "agent", id: "card-1", revision: 1 }]);
  const events = state.events(session.id, { after: 0, limit: 50 });
  expect(events.items.map(item => item.sequence)).toEqual(events.items.map((_, index) => index + 1));
  expect(state.events(session.id, { after: events.items[1]!.sequence, limit: 2 }).items).toEqual(events.items.slice(2, 4));
  const restored = qa.restart();
  expect(restored.get(session.id)).toEqual(view);
  expect(restored.begin(session.id, input).replayed).toBe(true);
});
it("停止与重启只终止活动回合，保留任务、产物与失败记录，不自动重发", async () => {
  const qa = await setup(), state = qa.state, session = state.create({ modelId: "qa", title: "验证" });
  state.begin(session.id, { turnId: "one", revision: 0, message: "工作" });
  state.createTask(session.id, "one", { id: "task", kind: "workflow-design", goal: "设计" });
  state.linkResource(session.id, "one", { type: "agent", id: "created" });
  const revision = state.get(session.id).revision;
  expect(() => state.lifecycle(session.id, { revision: revision, lifecycle: "deleted" })).toThrow(/运行/);
  state.cancel(session.id, "one"); state.cancel(session.id, "one");
  expect(state.get(session.id).turns[0]?.status).toBe("cancelled");
  expect(state.get(session.id).tasks[0]?.status).toBe("cancelled");
  state.begin(session.id, { turnId: "two", revision: state.get(session.id).revision, message: "再试" });
  state.createTask(session.id, "two", { id: "next", kind: "agent-design", goal: "设计" });
  const restarted = qa.restart(); expect(restarted.recoverInterrupted()).toBe(1); expect(restarted.recoverInterrupted()).toBe(0);
  expect(restarted.get(session.id).turns[1]?.status).toBe("interrupted");
  expect(restarted.get(session.id).resources).toEqual([{ type: "agent", id: "created" }]);
  expect(() => restarted.updateTask(session.id, "two", "next", { status: "succeeded" })).toThrow();
});
it("归档、软删除、分页与会话范围隔离，恢复不丢完整回合", async () => {
  const qa = await setup(), state = qa.state;
  const a = state.create({ modelId: "qa", title: "A" }), b = state.create({ modelId: "qa", title: "B" });
  for (let i = 0; i < 12; i++) {
    const turnId = `t${i}`;
    state.begin(a.id, { turnId, revision: state.get(a.id).revision, message: `问题${i}` });
    state.recordOperation({ id: `op${i}`, sessionId: a.id, turnId, tool: "list_agents", requestFingerprint: "hash",
      status: "succeeded", resources: [], arguments: {}, reservedId: `r${i}`, createdAt: i, updatedAt: i });
    state.complete(a.id, turnId, { reply: `回答${i}` });
  }
  const view = state.get(a.id); expect(view.turns).toHaveLength(10); expect(view.history.totalTurns).toBe(12);
  const previous = state.history(a.id, { before: view.turns[0]!.ordinal, limit: 2 });
  expect(previous.items.map(turn => turn.id)).toEqual(["t0", "t1"]);
  expect(previous.operations.map(operation => operation.turnId)).toEqual(["t0", "t1"]);
  expect(view.operations.map(operation => operation.turnId)).toEqual(view.turns.map(turn => turn.id));
  expect(() => state.cancel(b.id, "t0")).toThrow(/不存在/);
  expect(() => state.linkResource(b.id, "t0", { type: "agent", id: "foreign" })).toThrow();
  const archived = state.lifecycle(a.id, { revision: view.revision, lifecycle: "archived" });
  expect(() => state.begin(a.id, { turnId: "blocked", revision: archived.revision, message: "x" })).toThrow(/只读/);
  const deleted = state.lifecycle(a.id, { revision: archived.revision, lifecycle: "deleted" }); expect(() => state.get(a.id)).toThrow(/不存在/);
  expect(state.list({ lifecycle: "deleted", limit: 2 }).items[0]?.id).toBe(a.id);
  expect(() => state.events(a.id, { after: 0, limit: 2 })).toThrow();
  const restored = state.lifecycle(a.id, { revision: deleted.revision, lifecycle: "active" }); expect(restored.history.totalTurns).toBe(12);
  const first = state.list({ limit: 1 }); expect(first.nextCursor).toBeTruthy();
  expect(state.list({ limit: 1, cursor: first.nextCursor }).items[0]?.id).not.toBe(first.items[0]?.id);
  expect(() => state.list({ limit: 1, lifecycle: "deleted", cursor: first.nextCursor })).toThrow(/游标/);
});
it("事件落盘失败时回滚整次变更，不留下任务与修订不一致的半成品", async () => {
  const qa = await setup(), state = qa.state;
  const session = state.create({ modelId: "qa", title: "原子验证" });
  const repository = new WorkbenchRepository(qa.db), service = new WorkbenchStateService(repository);
  service.begin(session.id, { turnId: "first", revision: 0, message: "创建" });
  const before = service.get(session.id);
  const fail = vi.spyOn(repository, "append").mockImplementationOnce(() => { throw new Error("fixture disk failure"); });
  expect(() => service.createTask(session.id, "first", { id: "candidate", kind: "agent-design", goal: "设计" })).toThrow("disk failure");
  fail.mockRestore(); expect(service.get(session.id)).toEqual(before);
  service.createTask(session.id, "first", { id: "candidate", kind: "agent-design", goal: "设计" });
  const unchanged = service.get(session.id);
  expect(() => service.updateTask(session.id, "first", "candidate", { status: "succeeded", resources: [{ type: "agent", id: "a", apiKey: "forged" } as never] })).toThrow();
  expect(service.get(session.id)).toEqual(unchanged);
});
it("SaaS 数据库不允许通过直接调用本地主会话存储绕过门禁", () => {
  const db = new WorkflowDatabase({ workflowDatabasePath: ":memory:", requireTenantContext: true });
  try {
    const state = new WorkbenchStateService(new WorkbenchRepository(db));
    expect(() => state.create({ modelId: "qa" })).toThrow(/SaaS/);
    expect(() => state.list()).toThrow(/SaaS/);
  } finally { db.onModuleDestroy(); }
});
it("显式停止本轮等待中的任务，完成回复则保留待回答问题", async () => {
  const { state } = await setup(), session = state.create({ modelId: "qa" });
  state.begin(session.id, { turnId: "one", revision: 0, message: "设计" });
  state.createTask(session.id, "one", { id: "task", kind: "agent-design", goal: "设计" });
  state.updateTask(session.id, "one", "task", { status: "awaiting_user", question: "使用什么语言？" });
  state.cancel(session.id, "one");
  expect(state.get(session.id).tasks[0]?.status).toBe("cancelled");
});
it("备份恢复包含主会话、任务、资源与连续事件，恢复后不复用缓存连接", async () => {
  const { state, db } = await setup(), session = state.create({ modelId: "qa" });
  state.begin(session.id, { turnId: "one", revision: 0, message: "设计" });
  state.createTask(session.id, "one", { id: "task", kind: "agent-design", goal: "设计" });
  state.updateTask(session.id, "one", "task", { status: "succeeded", resources: [{ type: "agent", id: "saved" }] });
  state.complete(session.id, "one", { reply: "方案完成" });
  const snapshot = state.get(session.id), events = state.events(session.id);
  const backup = await db.backup("workbench");
  state.begin(session.id, { turnId: "two", revision: snapshot.revision, message: "新需求" });
  await db.restore(backup);
  expect(state.get(session.id)).toEqual(snapshot); expect(state.events(session.id)).toEqual(events);
  state.begin(session.id, { turnId: "two", revision: snapshot.revision, message: "恢复后继续" });
  expect(state.get(session.id).turns.at(-1)?.status).toBe("running");
});
it("主会话记忆、上下文记录和当前任务重启后保持一致，旧成功历史不重复注入", async () => {
  const qa = await setup(), state = qa.state, session = state.create({ modelId: "qa" });
  state.begin(session.id, { turnId: "one", revision: 0, message: "翻译保留 Orbit" });
  state.createTask(session.id, "one", { id: "translator", kind: "agent-design", goal: "翻译" });
  state.updateTask(session.id, "one", "translator", { status: "awaiting_user", question: "确认前缀？" });
  state.complete(session.id, "one", { reply: "确认前缀？" });
  state.begin(session.id, { turnId: "two", revision: state.get(session.id).revision, message: "暂时保留方案" });
  const revision = state.context(session.id, "two").sessionRevision;
  const memory = { revision: 1, basedOnSessionRevision: revision, coveredThroughMessageId: "w1-assistant", summary: "翻译任务保留 Orbit，前缀待确认", confirmedConstraints: [{ text: "翻译保留 Orbit", sourceMessageId: "w1-user" }], openQuestions: [{ text: "确认前缀？", sourceMessageId: "w1-assistant" }] };
  const progress = { generation: { calls: 1, completedCalls: 1, knownUsageCalls: 0 }, summary: { calls: 1, completedCalls: 1, knownUsageCalls: 0 }, reservedTokens: 6000, contextWindowTokens: 16000 };
  state.complete(session.id, "two", { reply: "已保留", context: { type: "result", text: "已保留", progress, memory, contextSnapshot: { sessionRevision: revision, memoryRevision: 1, coveredThroughMessageId: "w1-assistant", includedMessageIds: [], estimatedInputTokens: 2000, inputBudgetTokens: 7808, contextWindowTokens: 16000, outputReserveTokens: 4096, toolReserveTokens: 4096, estimator: "tokenx-1.3-margin-20pct", summaryCalls: 1 } } });
  const before = state.get(session.id), restarted = qa.restart();
  expect(restarted.get(session.id)).toEqual(before);
  expect(restarted.get(session.id).currentTaskId).toBe("translator");
  restarted.begin(session.id, { turnId: "three", revision: before.revision, message: "回来继续" });
  expect(restarted.context(session.id, "three").history.map(item => item.ordinal)).toEqual([2]);
  expect(restarted.context(session.id, "three").memory).toEqual(memory);
});
