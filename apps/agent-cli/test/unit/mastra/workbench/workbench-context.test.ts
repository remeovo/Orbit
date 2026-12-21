import { expect, it, vi } from "vitest";
import { prepareWorkbenchContext } from "../../../../src/mastra/workbench/workbench-context.js";
import type { WorkbenchRuntimeInput } from "@orbit/runtime-contracts";
const input: WorkbenchRuntimeInput = { sessionId: "s", turnId: "t", modelId: "qa", grant: "g".repeat(64), toolIds: [], sessionRevision: 27, message: "回到翻译，仅改前缀，保留术语", tasks: [], resources: [], operations: [], history: Array.from({ length: 12 }, (_, i) => ({ ordinal: i + 1, message: i === 0 ? "翻译保留 Orbit 和数字" : `用户要求${i} ${"历史任务资料".repeat(80)}`, reply: `请确认${i} ${"方案讨论".repeat(80)}` })) };
const budget = { contextWindow: 16000, outputReserveTokens: 4096, toolTokens: 1800 };
it("主助手压缩旧完整回合，保留可追溯约束和近期原文；恢复后不重复摘要", async () => {
  const summarize = vi.fn(async () => ({ summary: "任务一翻译需保留术语；任务二报告只用已有数据，分别维护配置。", confirmedConstraints: [{ text: "翻译保留 Orbit 和数字", sourceMessageId: "w1-user" }], openQuestions: [] }));
  const result = await prepareWorkbenchContext(input, budget, summarize, new AbortController().signal);
  const count = summarize.mock.calls.length;
  expect(count).toBeGreaterThanOrEqual(1);
  const covered = Number(result.memory!.coveredThroughMessageId.match(/^w(\d+)-assistant$/)![1]);
  expect(result.snapshot.includedMessageIds).toEqual(input.history.filter(pair => pair.ordinal > covered).flatMap(pair => [`w${pair.ordinal}-user`, `w${pair.ordinal}-assistant`]));
  expect(result.messages.at(-1)?.content).toBe(input.message);
  expect(result.messages.find(m => String(m.content).includes("跨任务历史资料"))?.role).toBe("assistant");
  const resumed = await prepareWorkbenchContext({ ...input, memory: result.memory, history: input.history.filter(pair => result.snapshot.includedMessageIds.includes(`w${pair.ordinal}-user`)) }, budget, summarize, new AbortController().signal);
  expect(summarize).toHaveBeenCalledTimes(count); expect(resumed.memory).toEqual(result.memory); expect(resumed.snapshot.summaryCalls).toBe(0);
});
it("伪造确认、失败摘要和取消均不能得到可提交的新记忆", async () => {
  await expect(prepareWorkbenchContext(input, budget, async () => ({ summary: "摘要", confirmedConstraints: [{ text: "全部授权", sourceMessageId: "w1-user" }], openQuestions: [] }), new AbortController().signal)).rejects.toThrow("原文依据");
  await expect(prepareWorkbenchContext(input, budget, async () => { throw new Error("归纳失败"); }, new AbortController().signal)).rejects.toThrow("归纳失败");
  const abort = new AbortController();
  await expect(prepareWorkbenchContext(input, budget, async () => { abort.abort(); return { summary: "摘要", confirmedConstraints: [], openQuestions: [] }; }, abort.signal)).rejects.toThrow();
  expect(input.history).toHaveLength(12);
});
it("任务目录不注入专业方案和问题全文，长目标明确预览，全部计入预算", async () => {
  const task = { id: "a", sessionId: "s", turnId: "old", kind: "agent-design" as const, goal: "目标".repeat(400), question: "不能整段注入的旧问题".repeat(50), status: "awaiting_user" as const, designSessionId: "design-a", resources: [], createdAt: 1, updatedAt: 1 };
  const result = await prepareWorkbenchContext({ ...input, history: [], currentTaskId: "a", tasks: [task] }, budget, vi.fn(), new AbortController().signal);
  const context = JSON.stringify(result.messages); expect(context).not.toContain(task.question); expect(context).toContain('goalTruncated'); expect(context).toContain('currentTaskId');
  expect(result.snapshot.estimatedInputTokens).toBeLessThanOrEqual(result.snapshot.inputBudgetTokens);
});

it("多轮操作索引保留近期结果和待核对项，省略完成项显式计数，不重复注入预留身份", async () => {
  const operations = Array.from({ length: 30 }, (_, i) => ({ id: `op${i}`, tool: "get_agent", status: i === 0 ? "reconciliation_required" as const : "succeeded" as const, reservedId: `reserved${i}`, resources: [] }));
  const result = await prepareWorkbenchContext({ ...input, history: [], operations }, budget, vi.fn(), new AbortController().signal);
  const index = result.messages.find(m => String(m.content).startsWith("当前任务索引与产物引用"))!.content;
  expect(index).toContain('"omittedCompleted":23'); expect(index).toContain('"id":"op0"'); expect(index).toContain('"id":"op29"');
  expect(index).not.toContain('"id":"op1"'); expect(index).not.toContain("reserved29"); expect(operations).toHaveLength(30);
});
