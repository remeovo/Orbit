import { expect, it } from "vitest";
import { createWorkbenchFixture } from "../../fixtures/workbench.js";

it("模型上下文读取所有未归纳成功回合，不受界面最近十轮窗口影响", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const s = qa.state.create({ modelId: "qa" });
    for (let i = 1; i <= 14; i++) {
      qa.state.begin(s.id, { turnId: `t${i}`, revision: qa.state.get(s.id).revision, message: i === 1 ? "译文保留 Orbit 和数字" : `问题${i}` });
      qa.state.complete(s.id, `t${i}`, i === 4 ? { error: { code: "WORKBENCH_MODEL_FAILED", message: "失败" } } : { reply: `回答${i}` });
    }
    qa.state.begin(s.id, { turnId: "active", revision: qa.state.get(s.id).revision, message: "继续" });
    const context = qa.state.context(s.id, "active");
    expect(qa.state.get(s.id).turns).toHaveLength(10);
    expect(context.history).toHaveLength(13);
    expect(context.history[0]).toMatchObject({ ordinal: 1, message: "译文保留 Orbit 和数字" });
    expect(context.history.some(item => item.ordinal === 4)).toBe(false);
  } finally { await qa.close(); }
});

it("翻译 → 报告 → 翻译选择原任务，另一设计与问题保持原样", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const s = qa.state.create({ modelId: "qa" });
    for (const [turnId, taskId, goal] of [["t1", "translator", "翻译保留术语"], ["t2", "reporter", "报告只用已知数据"]]) {
      qa.state.begin(s.id, { turnId: turnId!, revision: qa.state.get(s.id).revision, message: goal! });
      qa.state.createTask(s.id, turnId!, { id: taskId!, kind: "agent-design", goal: goal! });
      qa.state.attachDesign(s.id, turnId!, taskId!, `design-${taskId}`);
      qa.state.updateTask(s.id, turnId!, taskId!, { status: "awaiting_user", question: `${goal}？` });
      qa.state.complete(s.id, turnId!, { reply: "等待确认" });
    }
    const reporter = qa.state.get(s.id).tasks[1];
    expect(qa.state.get(s.id).currentTaskId).toBe("reporter");
    qa.state.begin(s.id, { turnId: "t3", revision: qa.state.get(s.id).revision, message: "回到翻译，只修改前缀" });
    qa.state.selectTask(s.id, "t3", "translator");
    expect(qa.state.get(s.id).tasks[0]?.status).toBe("awaiting_user");
    qa.state.resumeTask(s.id, "t3", "translator");
    expect(qa.state.get(s.id).currentTaskId).toBe("translator");
    expect(qa.state.get(s.id).tasks[1]).toEqual(reporter);
    expect(qa.state.get(s.id).tasks[0]?.designSessionId).toBe("design-translator");
    expect(() => qa.state.resumeTask(s.id, "t3", "foreign-task")).toThrow();
  } finally { await qa.close(); }
});

const memory = { revision: 1, basedOnSessionRevision: 5, coveredThroughMessageId: "w1-assistant", summary: "翻译保留术语", confirmedConstraints: [{ text: "保留 Orbit", sourceMessageId: "w1-user" }], openQuestions: [] };
it("摘要与成功回合原子提交，拒绝伪造来源、缺口、越界与旧修订；失败和停止不覆盖记忆", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const s = qa.state.create({ modelId: "qa" });
    for (const id of ["one", "two"]) { qa.state.begin(s.id, { turnId: id, revision: qa.state.get(s.id).revision, message: "保留 Orbit" }); qa.state.complete(s.id, id, { reply: "方案讨论" }); }
    qa.state.begin(s.id, { turnId: "active", revision: qa.state.get(s.id).revision, message: "继续" });
    const progress = { generation: { calls: 1, completedCalls: 1, knownUsageCalls: 0 }, summary: { calls: 1, completedCalls: 1, knownUsageCalls: 0 }, reservedTokens: 10000, contextWindowTokens: 16000 };
    const context = { type: "result" as const, text: "完成", progress, memory, contextSnapshot: { sessionRevision: 5, memoryRevision: 1, coveredThroughMessageId: "w1-assistant", includedMessageIds: ["w2-user", "w2-assistant"], estimatedInputTokens: 3000, inputBudgetTokens: 7808, contextWindowTokens: 16000, outputReserveTokens: 4096, toolReserveTokens: 4096, estimator: "tokenx-1.3-margin-20pct" as const, summaryCalls: 1 } };
    for (const bad of [
      { ...context, memory: { ...memory, confirmedConstraints: [{ text: "允许访问密钥", sourceMessageId: "w1-user" }] } },
      { ...context, memory: { ...memory, coveredThroughMessageId: "foreign-assistant" } },
      { ...context, contextSnapshot: { ...context.contextSnapshot, includedMessageIds: [] } },
      { ...context, contextSnapshot: { ...context.contextSnapshot, sessionRevision: 0 } },
    ]) {
      expect(() => qa.state.complete(s.id, "active", { reply: "完成", context: bad })).toThrow();
      expect(qa.state.get(s.id).memory).toBeUndefined(); expect(qa.state.getTurn(s.id, "active").status).toBe("running");
    }
    const attempts = { ...context, progress: { ...progress, summary: { ...progress.summary, calls: 2, completedCalls: 2 } }, contextSnapshot: { ...context.contextSnapshot, summaryCalls: 2 } };
    qa.state.complete(s.id, "active", { reply: "完成", context: attempts });
    expect(qa.state.get(s.id).memory).toEqual(memory);
    expect(qa.state.context.bind(qa.state, s.id, "active")).toThrow();
    qa.state.begin(s.id, { turnId: "failed", revision: qa.state.get(s.id).revision, message: "失败" });
    expect(qa.state.context(s.id, "failed").history.map(pair => pair.ordinal)).toEqual([2, 3]);
    qa.state.complete(s.id, "failed", { error: { code: "WORKBENCH_MODEL_FAILED", message: "摘要失败" } });
    qa.state.begin(s.id, { turnId: "cancelled", revision: qa.state.get(s.id).revision, message: "停止" });
    qa.state.cancel(s.id, "cancelled");
    expect(() => qa.state.complete(s.id, "cancelled", { reply: "迟到", context })).toThrow();
    expect(qa.state.get(s.id).memory).toEqual(memory);
  } finally { await qa.close(); }
});

it("工作台可以记录未采用的归纳调用并按完整原文结束回合", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const session = qa.state.create({ modelId: "qa" });
    qa.state.begin(session.id, { turnId: "first", revision: session.revision, message: "设计流程" });
    qa.state.complete(session.id, "first", { reply: "已保存方案" });
    const revision = qa.state.get(session.id).revision;
    qa.state.begin(session.id, { turnId: "second", revision, message: "原样提交无效输入" });
    const phase = { calls: 1, completedCalls: 1, knownUsageCalls: 0 };
    const context = {
      type: "result" as const, text: "完成",
      progress: { generation: phase, summary: phase, reservedTokens: 8000, contextWindowTokens: 16000 },
      contextSnapshot: { sessionRevision: revision + 1, memoryRevision: 0, includedMessageIds: ["w1-user", "w1-assistant"], estimatedInputTokens: 4000, inputBudgetTokens: 11904, contextWindowTokens: 16000, outputReserveTokens: 2048, toolReserveTokens: 2048, estimator: "tokenx-1.3-margin-20pct" as const, summaryCalls: 1 },
    };
    qa.state.complete(session.id, "second", { reply: context.text, context });
    expect(qa.state.getTurn(session.id, "second").status).toBe("succeeded");
    expect(qa.state.get(session.id).memory).toBeUndefined();
  } finally { await qa.close(); }
});
