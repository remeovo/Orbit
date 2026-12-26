import { BUILDER_RUN_LIMITS, parseBuilderMemory, type AgentBuilderMessage, type BuilderDesignMemory, type BuilderContextSnapshot, type AgentInputMessage } from "@orbit/runtime-contracts";
import { summarySources } from "./summary-sources.js";
import { estimateTokenCount } from "tokenx";
import { BuilderRuntimeError, BuilderSummaryFormatError, BuilderSummaryReferenceError, BuilderSummaryTruncatedError } from "../builder/builder-runtime-error.js";

/** 使用 tokenx 与20%余量估算，不能作为供应商精确计费。 */
export function builderTokens(value: unknown) {
  return Math.ceil(estimateTokenCount(typeof value === "string" ? value : JSON.stringify(value)) * 1.2) + 16;
}
/** 摘要重试时限制注入主提示的记忆长度，或要求模型直接生成简短输出。 */
export interface BuilderSummaryOptions { maxMemoryTokens?: number; retryTruncated?: true }

/** 归纳器只接收完整历史资料，不允许执行领域工具。 */
export type BuilderSummarizer = (previous: BuilderDesignMemory | undefined, messages: AgentBuilderMessage[], signal: AbortSignal, options?: BuilderSummaryOptions) => Promise<Pick<BuilderDesignMemory, "summary" | "confirmedConstraints" | "openQuestions">>;
/** 两种助手共用完整回合选择、来源验证与有界归纳；领域上下文由各自 compose 提供。 */
export async function prepareHistoryContext(input: {
  history: AgentBuilderMessage[]; memory?: BuilderDesignMemory; contextWindow: number;
  outputReserveTokens: number; toolReserveTokens: number; toolTokens: number; sessionRevision: number;
  compose: (history: AgentBuilderMessage[], memory?: BuilderDesignMemory) => AgentInputMessage[];
}, summarize: BuilderSummarizer, signal: AbortSignal) {
  signal.throwIfAborted();
  const rounds: AgentBuilderMessage[][] = [];
  const seen = new Set<string>();
  for (let i = 0; i < input.history.length; i += 2) {
    const pair = input.history.slice(i, i + 2);
    if (pair.length !== 2 || pair[0]!.role !== "user" || pair[1]!.role !== "assistant") throw new BuilderRuntimeError("BUILDER_CONTEXT_FAILED", "搭建历史必须包含完整回合，原始记录保留，请检查会话。");
    for (const m of pair) {
      if (!m.id || seen.has(m.id) || typeof m.content !== "string" || m.content.length > BUILDER_RUN_LIMITS.maxOutputChars) throw new BuilderRuntimeError("BUILDER_CONTEXT_FAILED", "搭建历史消息无效。");
      seen.add(m.id);
    }
    rounds.push(pair);
  }
  let memory = input.memory ? parseBuilderMemory(input.memory) : undefined;
  const { outputReserveTokens, toolReserveTokens } = input;
  const inputBudgetTokens = input.contextWindow - outputReserveTokens - toolReserveTokens;
  const compose = input.compose;
  const cost = (recent: AgentBuilderMessage[], currentMemory = memory) => builderTokens(compose(recent, currentMemory)) + input.toolTokens;
  if (cost([]) > inputBudgetTokens) throw new BuilderRuntimeError("BUILDER_CONTEXT_FAILED", "当前方案、Skill、目录或本轮需求超过上下文预算，请缩小需求或调整规划模型容量。");
  // 保留滞回窗口：不足8轮先保留原文，达到阈值时归纳到4轮，避免每轮摘要。
  let keep = rounds.length < 8 ? rounds.length : 4;
  // 很短的确认对话先保留原文，避免摘要反而变长或额外收费；仍受总预算和消息上限约束。
  if (rounds.length <= 32 && cost(input.history) <= inputBudgetTokens && builderTokens(rounds.slice(0, -4).flat()) < 1024) keep = rounds.length;
  while (keep > 0 && cost(rounds.slice(-keep).flat()) > inputBudgetTokens) keep--;
  // 单个过大的旧回合也走摘要；不会截断文本或半个回合。
  const selected = keep ? rounds.slice(-keep) : [];
  const pending = rounds.slice(0, rounds.length - keep);
  const summaryBudget = input.contextWindow - Math.max(outputReserveTokens, BUILDER_RUN_LIMITS.summaryOutputTokens) - 1024;
  let summaryCalls = 0;
  let retriedInvalidReference = false;
  let summaryOptions: BuilderSummaryOptions | undefined;
  while (pending.length || cost(selected.flat()) > inputBudgetTokens) {
    signal.throwIfAborted();
    if (!pending.length) {
      const displaced = selected.shift();
      if (!displaced) throw new BuilderRuntimeError("BUILDER_CONTEXT_FAILED", "设计摘要与当前方案超过上下文预算，请缩小需求。");
      pending.push(displaced);
    }
    const batchRounds: AgentBuilderMessage[][] = [];
    while (pending.length) {
      const next = [...batchRounds, pending[0]!].flat();
      if (builderTokens(summarySources(memory, next).input) > summaryBudget) break;
      batchRounds.push(pending.shift()!);
    }
    const batch = batchRounds.flat();
    if (!batch.length) throw new BuilderRuntimeError("BUILDER_CONTEXT_FAILED", "单个历史回合超过摘要预算，原始历史未修改；请调整规划模型容量。");
    if (++summaryCalls > BUILDER_RUN_LIMITS.maxSummaryCalls) throw new BuilderRuntimeError("BUILDER_RESOURCE_LIMIT", "本轮需要归纳的历史过多，请分步整理，原始记录仍保留。");
    let compact: Awaited<ReturnType<BuilderSummarizer>>;
    try {
      compact = await summarize(memory, batch, signal, summaryOptions);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof BuilderSummaryTruncatedError || error instanceof BuilderSummaryFormatError || error instanceof BuilderSummaryReferenceError)) throw error;
      // 完整原文能装入窗口时，不采用无法校验的摘要。
      if (cost([...batchRounds, ...pending, ...selected].flat()) <= inputBudgetTokens) {
        selected.unshift(...batchRounds, ...pending.splice(0));
        break;
      }
      if (error instanceof BuilderSummaryTruncatedError || error instanceof BuilderSummaryFormatError) {
        if (summaryOptions?.retryTruncated || summaryCalls >= BUILDER_RUN_LIMITS.maxSummaryCalls) throw error;
        summaryOptions = { ...summaryOptions, retryTruncated: true };
        pending.unshift(...batchRounds);
        continue;
      }
      if (retriedInvalidReference || summaryCalls >= BUILDER_RUN_LIMITS.maxSummaryCalls) throw error;
      retriedInvalidReference = true;
      pending.unshift(...batchRounds);
      continue;
    }
    signal.throwIfAborted();
    const candidate = parseBuilderMemory({ ...compact, revision: (memory?.revision ?? 0) + 1, basedOnSessionRevision: input.sessionRevision, coveredThroughMessageId: batch.at(-1)!.id });
    for (const [key, role] of [["confirmedConstraints", "user"], ["openQuestions", "assistant"]] as const) {
      for (const fact of candidate[key]) {
        const prior = memory?.[key].some(item => item.text === fact.text && item.sourceMessageId === fact.sourceMessageId);
        const source = batch.find(m => m.id === fact.sourceMessageId && m.role === role);
        if (!prior && (!source || !source.content.includes(fact.text))) throw new BuilderRuntimeError("BUILDER_CONTEXT_FAILED", "设计摘要包含没有原文依据的确认或问题，原始历史仍保留。");
      }
    }
    const candidateTokens = builderTokens(candidate);
    const sourceTokens = builderTokens({ previous: memory, messages: batch });
    const shrank = candidateTokens < sourceTokens;
    if (!shrank) {
      // 主动归纳没有收益时保留仍可装入窗口的完整原文。
      if (cost([...batchRounds, ...pending, ...selected].flat()) <= inputBudgetTokens) {
        selected.unshift(...batchRounds, ...pending.splice(0));
        break;
      }
      // 只归纳一个短回合时，合并下一完整回合重新归纳，覆盖点仍从原位置开始。
      const nextRound = selected[0];
      if (summaryOptions?.maxMemoryTokens === undefined && !pending.length && nextRound
        && builderTokens(summarySources(memory, [...batch, ...nextRound]).input) <= summaryBudget) {
        pending.push(...batchRounds, selected.shift()!);
        continue;
      }
    }
    const minimumCost = cost([], candidate);
    if (!shrank || minimumCost > inputBudgetTokens) {
      // 用同一批原文再归纳，未采用的候选不推进覆盖位置。
      if (summaryOptions?.maxMemoryTokens !== undefined || summaryCalls >= BUILDER_RUN_LIMITS.maxSummaryCalls) {
        throw new BuilderRuntimeError("BUILDER_CONTEXT_FAILED", shrank ? "设计摘要与当前方案超过上下文预算，请缩小需求。" : "设计摘要没有缩减上下文，请重试；原始历史仍保留。");
      }
      const windowLimit = candidateTokens - Math.max(0, minimumCost - inputBudgetTokens);
      summaryOptions = { ...summaryOptions, maxMemoryTokens: Math.max(1, Math.min(sourceTokens - 1, windowLimit)) };
      pending.unshift(...batchRounds);
      continue;
    }
    memory = candidate;
  }
  const history = selected.flat();
  const snapshot: BuilderContextSnapshot = { sessionRevision: input.sessionRevision, memoryRevision: memory?.revision ?? 0, includedMessageIds: history.map(m => m.id), ...(memory ? { coveredThroughMessageId: memory.coveredThroughMessageId } : {}), estimatedInputTokens: cost(history), inputBudgetTokens, contextWindowTokens: input.contextWindow, outputReserveTokens, toolReserveTokens, estimator: "tokenx-1.3-margin-20pct", summaryCalls };
  return { messages: compose(history, memory), history, memory, snapshot };
}
