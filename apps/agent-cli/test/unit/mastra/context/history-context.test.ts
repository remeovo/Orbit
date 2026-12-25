import type { AgentBuilderMessage } from "@orbit/runtime-contracts";
import { expect, it, vi } from "vitest";
import { builderTokens, prepareHistoryContext } from "../../../../src/mastra/context/history-context.js";
import { BuilderSummaryFormatError, BuilderSummaryReferenceError } from "../../../../src/mastra/builder/builder-runtime-error.js";

const history = Array.from({ length: 12 }, (_, index): AgentBuilderMessage => ({
  id: `message-${index}`,
  role: index % 2 ? "assistant" : "user",
  content: index < 2 ? `设计后确认 ${index}` : `回合 ${index} ${"出货记录和数字核对".repeat(55)}`,
  at: index,
}));
const input = {
  history, sessionRevision: 6, outputReserveTokens: 1024, toolReserveTokens: 512, toolTokens: 1200,
  compose: (recent: AgentBuilderMessage[], memory?: { summary: string }) => [
    ...(memory ? [{ role: "assistant" as const, content: memory.summary }] : []),
    ...recent.map(({ role, content }) => ({ role, content })),
    { role: "user" as const, content: "用同一工作流试跑错误类型" },
  ],
};

it("首个短回合归纳后反而变长时合并下一个完整回合，原请求继续", async () => {
  const expanded = { summary: "重复说明".repeat(100), confirmedConstraints: [], openQuestions: [] };
  const compact = { summary: "出货流程已经确认", confirmedConstraints: [], openQuestions: [] };
  const summarize = vi.fn().mockResolvedValueOnce(expanded).mockResolvedValue(compact);
  const rawTokens = builderTokens(input.compose(history)) + input.toolTokens;
  const contextWindow = rawTokens + input.outputReserveTokens + input.toolReserveTokens - 1;
  const result = await prepareHistoryContext({ ...input, contextWindow }, summarize, new AbortController().signal);
  expect(summarize.mock.calls.map(([, messages]) => messages.map((message: AgentBuilderMessage) => message.id))).toEqual([
    history.slice(0, 2).map(message => message.id),
    history.slice(0, 4).map(message => message.id),
  ]);
  expect(result.memory).toMatchObject({ summary: compact.summary, revision: 1, coveredThroughMessageId: history[3]!.id });
  expect(result.history).toEqual(history.slice(4));
  expect(result.messages.at(-1)?.content).toBe("用同一工作流试跑错误类型");
  expect(result.snapshot.estimatedInputTokens).toBeLessThanOrEqual(result.snapshot.inputBudgetTokens);
});

it("主动归纳未缩减且原文仍放得下时，保留所有完整回合", async () => {
  const longerHistory = Array.from({ length: 16 }, (_, index): AgentBuilderMessage => ({
    id: `short-${index}`, role: index % 2 ? "assistant" : "user", content: `原文${index} ${"核对".repeat(110)}`, at: index,
  }));
  const summarize = vi.fn().mockResolvedValue({ summary: "重复说明".repeat(530), confirmedConstraints: [], openQuestions: [] });
  const result = await prepareHistoryContext({ ...input, history: longerHistory, contextWindow: 12000 }, summarize, new AbortController().signal);
  expect(summarize).toHaveBeenCalledOnce();
  expect(result.memory).toBeUndefined();
  expect(result.history).toEqual(longerHistory);
});

it("主动摘要误引原文但窗口放得下时，保留原文且记录失败的模型调用", async () => {
  const longerHistory = Array.from({ length: 16 }, (_, index): AgentBuilderMessage => ({
    id: `short-${index}`, role: index % 2 ? "assistant" : "user", content: `原文${index} ${"核对".repeat(110)}`, at: index,
  }));
  const summarize = vi.fn().mockRejectedValue(new BuilderSummaryReferenceError());
  const result = await prepareHistoryContext({ ...input, history: longerHistory, contextWindow: 12000 }, summarize, new AbortController().signal);
  expect(summarize).toHaveBeenCalledOnce();
  expect(result.history).toEqual(longerHistory);
  expect(result.memory).toBeUndefined();
  expect(result.snapshot.summaryCalls).toBe(1);
});

it("归纳是必需的时只重试一次来源错误，并用验证后的原文来源推进覆盖", async () => {
  const rounds = history.map((message, index) => index < 2 ? { ...message, content: message.content + "核对".repeat(100) } : message);
  const valid = { summary: "已确认出货流程", confirmedConstraints: [{ text: history[0]!.content, sourceMessageId: history[0]!.id }], openQuestions: [] };
  const bad = new BuilderSummaryReferenceError();
  const summarize = vi.fn().mockRejectedValueOnce(bad).mockResolvedValueOnce(valid);
  const rawTokens = builderTokens(input.compose(rounds)) + input.toolTokens;
  const contextWindow = rawTokens + input.outputReserveTokens + input.toolReserveTokens - 30;
  const contextInput = { ...input, history: rounds, contextWindow };
  const result = await prepareHistoryContext(contextInput, summarize, new AbortController().signal);
  expect(summarize).toHaveBeenCalledTimes(2);
  expect(summarize.mock.calls[0]?.[1]).toEqual(summarize.mock.calls[1]?.[1]);
  expect(result.memory).toMatchObject({ ...valid, revision: 1, coveredThroughMessageId: history[1]!.id });
  expect(result.history).toEqual(history.slice(2));
  expect(result.snapshot.summaryCalls).toBe(2);
  const alwaysInvalid = vi.fn().mockRejectedValue(bad);
  await expect(prepareHistoryContext(contextInput, alwaysInvalid, new AbortController().signal)).rejects.toBe(bad);
  expect(alwaysInvalid).toHaveBeenCalledTimes(2);
});

it("归纳 JSON 无效时用同批原文限次重试，只有有效摘要推进覆盖位置", async () => {
  const rounds = history.map((message, index) => index < 2 ? { ...message, content: message.content + "核对".repeat(100) } : message);
  const rawTokens = builderTokens(input.compose(rounds)) + input.toolTokens;
  const contextWindow = rawTokens + input.outputReserveTokens + input.toolReserveTokens - 30;
  const malformed = new BuilderSummaryFormatError();
  const summary = { summary: "已确认该导入流程", confirmedConstraints: [], openQuestions: [] };
  const summarize = vi.fn().mockRejectedValueOnce(malformed).mockResolvedValueOnce(summary);
  const result = await prepareHistoryContext({ ...input, history: rounds, contextWindow }, summarize, new AbortController().signal);
  expect(summarize.mock.calls[0]?.[1]).toEqual(summarize.mock.calls[1]?.[1]);
  expect(summarize.mock.calls[1]?.[3]).toMatchObject({ retryTruncated: true });
  expect(result.memory).toMatchObject({ ...summary, revision: 1 });
  const invalid = vi.fn().mockRejectedValue(malformed);
  await expect(prepareHistoryContext({ ...input, history: rounds, contextWindow }, invalid, new AbortController().signal)).rejects.toBe(malformed);
  expect(invalid).toHaveBeenCalledTimes(2);
});

it("首份摘要比原文短但仍超出可用窗口时，用同批完整原文生成更短的摘要", async () => {
  const longTurn = history.slice(2, 4);
  const contextWindow = input.outputReserveTokens + input.toolReserveTokens + builderTokens(input.compose([])) + 7200 + 120;
  const options = { ...input, history: longTurn, contextWindow, toolTokens: 7200 };
  const tooLarge = { summary: "重复的背景和解释".repeat(45), confirmedConstraints: [], openQuestions: [] };
  const fact = { text: longTurn[0]!.content.slice(0, 30), sourceMessageId: longTurn[0]!.id };
  const fitting = { summary: "已核对历史出货记录", confirmedConstraints: [fact], openQuestions: [] };
  const summarize = vi.fn().mockResolvedValueOnce(tooLarge).mockResolvedValueOnce(fitting);
  const result = await prepareHistoryContext(options, summarize, new AbortController().signal);
  expect(summarize).toHaveBeenCalledTimes(2);
  expect(summarize.mock.calls[0]?.[1]).toEqual(longTurn);
  expect(summarize.mock.calls[1]?.[1]).toEqual(longTurn);
  expect(summarize.mock.calls[1]?.[3]?.maxMemoryTokens).toBeGreaterThan(0);
  expect(summarize.mock.calls[1]?.[3]?.maxMemoryTokens).toBeLessThan(builderTokens(tooLarge));
  expect(result.memory).toMatchObject({ ...fitting, revision: 1, coveredThroughMessageId: longTurn[1]!.id });
  expect(result.snapshot).toMatchObject({ includedMessageIds: [], summaryCalls: 2 });
  expect(result.snapshot.estimatedInputTokens).toBeLessThanOrEqual(result.snapshot.inputBudgetTokens);

  const alwaysTooLarge = vi.fn().mockResolvedValue(tooLarge);
  await expect(prepareHistoryContext(options, alwaysTooLarge, new AbortController().signal)).rejects.toThrow("设计摘要与当前方案超过上下文预算");
  expect(alwaysTooLarge).toHaveBeenCalledTimes(2);
});

it("仅有一个待归纳回合且摘要未缩短时，用原文重试一次", async () => {
  const history = input.history.slice(2, 4);
  const toolTokens = 7200;
  const contextWindow = input.outputReserveTokens + input.toolReserveTokens + builderTokens(input.compose([])) + toolTokens + 120;
  const options = { ...input, history, toolTokens, contextWindow };
  const expanded = { summary: "重复的背景和解释".repeat(180), confirmedConstraints: [], openQuestions: [] };
  const compact = { summary: "已核对历史出货记录", confirmedConstraints: [], openQuestions: [] };
  const summarize = vi.fn().mockResolvedValueOnce(expanded).mockResolvedValueOnce(compact);
  const result = await prepareHistoryContext(options, summarize, new AbortController().signal);
  expect(summarize).toHaveBeenCalledTimes(2);
  expect(summarize.mock.calls[0]?.[1]).toEqual(history);
  expect(summarize.mock.calls[1]?.[1]).toEqual(history);
  expect(summarize.mock.calls[1]?.[3]?.maxMemoryTokens).toBeGreaterThan(0);
  expect(result.memory).toMatchObject({ ...compact, revision: 1, coveredThroughMessageId: history[1]!.id });
  expect(result.snapshot.estimatedInputTokens).toBeLessThanOrEqual(result.snapshot.inputBudgetTokens);

  const alwaysExpanded = vi.fn().mockResolvedValue(expanded);
  await expect(prepareHistoryContext(options, alwaysExpanded, new AbortController().signal)).rejects.toThrow("设计摘要没有缩减上下文");
  expect(alwaysExpanded).toHaveBeenCalledTimes(2);
});
