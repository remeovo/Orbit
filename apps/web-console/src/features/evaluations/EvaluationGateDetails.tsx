import type { EvaluationDataset, EvaluationGateDecision, EvaluationGatePolicy } from "@orbit/runtime-contracts";

/** Show only the thresholds that apply to this experiment. */
export function EvaluationGateRequirements({ policy }: { policy: EvaluationGatePolicy }) {
  return <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
    {policy.minCandidatePassPercent !== undefined && <li>候选通过率 ≥ {policy.minCandidatePassPercent}%</li>}
    {policy.maxCaseDropPoints !== undefined && <li>单条用例降幅 ≤ {policy.maxCaseDropPoints} 个百分点</li>}
  </ul>;
}

const percent = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

/** Explain a block using the observed sample counts and the relevant rule. */
export function EvaluationGateDetails({ decision, cases }: { decision: EvaluationGateDecision; cases: EvaluationDataset["cases"] }) {
  return <section aria-label="质量门禁" className="grid gap-1.5">
    <h3 className="text-sm font-medium">质量门禁</h3>
    <EvaluationGateRequirements policy={decision.policy} />
    {decision.gate === "inconclusive" && <p className="text-xs text-muted-foreground">部分样本取消或未能评分，无法确认是否通过。</p>}
    {decision.violations.length > 0 && <ul className="grid gap-1 text-xs text-destructive tabular-nums">
      {decision.violations.map(violation => violation.rule === "candidate_pass_rate"
        ? <li key={violation.rule}>候选通过率{violation.scored < violation.total ? "最高可达" : "为"} {percent.format(violation.bestPossiblePercent)}%，低于 {violation.minimumPercent}%（{violation.scored}/{violation.total} 已评分）</li>
        : <li key={violation.caseIndex}>{cases[violation.caseIndex]?.name} · 基线 {percent.format(violation.baselinePercent)}%，候选 {percent.format(violation.candidatePercent)}%，降幅超过 {violation.maxDropPoints} 个百分点</li>)}
    </ul>}
  </section>;
}
