import { BUILDER_RUN_LIMITS, type BuilderPhaseUsage, type BuilderRunProgress, type AgentBuilderEvent } from "@orbit/runtime-contracts";
import { BuilderRuntimeError } from "./builder-runtime-error.js";

/** 执行统计只保存计数和用量；每个模型步骤先核对整轮预算，再允许调用 SDK。 */
export class BuilderRun {
  private readonly usage = {
    generation: { calls: 0, completedCalls: 0, knownUsageCalls: 0 } as BuilderPhaseUsage,
    summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0 } as BuilderPhaseUsage,
  };
  private reservedTokens = 0;
  constructor(private readonly emit: (event: AgentBuilderEvent) => void, private readonly signal: AbortSignal, private readonly contextWindowTokens: number, private readonly budget: { maxModelCalls: number; maxReservedTokens: number } = { maxModelCalls: BUILDER_RUN_LIMITS.maxModelCalls, maxReservedTokens: BUILDER_RUN_LIMITS.maxReservedTokens }) {}
  begin(phase: "generation" | "summary", estimatedInputTokens: number, outputTokens: number) {
    this.signal.throwIfAborted();
    const current = this.usage[phase];
    if (current.calls >= (phase === "generation" ? BUILDER_RUN_LIMITS.maxSteps : BUILDER_RUN_LIMITS.maxSummaryCalls)
      || this.usage.generation.calls + this.usage.summary.calls >= this.budget.maxModelCalls)
      throw new BuilderRuntimeError(phase === "generation" ? "BUILDER_STEP_LIMIT" : "BUILDER_RESOURCE_LIMIT", "本轮模型调用达到上限，方案未保存，请分步整理设计。");
    const reserve = estimatedInputTokens + outputTokens;
    if (!Number.isSafeInteger(reserve) || reserve < 1 || this.reservedTokens + reserve > this.budget.maxReservedTokens)
      throw new BuilderRuntimeError("BUILDER_RESOURCE_LIMIT", "本轮累计估算 token 预留达到上限，方案未保存。");
    current.calls++; this.reservedTokens += reserve; this.publish();
  }
  complete(phase: "generation" | "summary", value: unknown) {
    const current = this.usage[phase];
    if (current.completedCalls >= current.calls) throw new Error("模型统计缺少对应开始记录。");
    current.completedCalls++;
    const usage = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (Number.isSafeInteger(usage.inputTokens) && Number(usage.inputTokens) >= 0 && Number.isSafeInteger(usage.outputTokens) && Number(usage.outputTokens) >= 0) {
      current.knownUsageCalls++; current.inputTokens = (current.inputTokens ?? 0) + Number(usage.inputTokens); current.outputTokens = (current.outputTokens ?? 0) + Number(usage.outputTokens);
    }
    this.publish();
  }
  snapshot(): BuilderRunProgress { return structuredClone({ ...this.usage, reservedTokens: this.reservedTokens, contextWindowTokens: this.contextWindowTokens }); }
  private publish() { if (!this.signal.aborted) this.emit({ type: "progress", progress: this.snapshot() }); }
}
