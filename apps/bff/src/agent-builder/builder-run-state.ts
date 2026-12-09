import { parseBuilderRunProgress, type BuilderRunProgress } from "@orbit/runtime-contracts";

/** 累计统计只能前进，拒绝倒退或丢失已知用量；不接受模型编造的账单数据。 */
export function validateBuilderProgress(value: BuilderRunProgress, previous?: BuilderRunProgress) {
  const next = parseBuilderRunProgress(value);
  if (previous) {
    if (next.contextWindowTokens !== previous.contextWindowTokens || next.reservedTokens < previous.reservedTokens) throw new Error("执行预算记录倒退。");
    for (const phase of ["generation", "summary"] as const) {
      for (const key of ["calls", "completedCalls", "knownUsageCalls", "inputTokens", "outputTokens"] as const) {
        if ((next[phase][key] ?? 0) < (previous[phase][key] ?? 0)) throw new Error("执行用量记录倒退。");
      }
    }
  }
  return next;
}
