import { useState } from "react";
import { mergeBuilderPlans, type AgentBuilderPlan, type AgentBuilderSession, type BuilderMergeChoices } from "@orbit/runtime-contracts";
import { builderFieldLabels, AgentBuilderPlanDiff } from "./AgentBuilderPlanDiff";

/** 冲突不覆盖本地输入；双方改动同一字段时逐项选择，合并仅生成待保存草稿。 */
export function AgentBuilderConflict({ base, local, latest, disabled, onResolve, onRefresh }: { base: AgentBuilderPlan; local: AgentBuilderPlan; latest: AgentBuilderSession; disabled: boolean; onResolve: (choices: BuilderMergeChoices, useLatest?: boolean) => void; onRefresh: () => void }) {
  const [choices, setChoices] = useState<BuilderMergeChoices>({});
  const comparison = mergeBuilderPlans(base, local, latest.plan);
  const merged = mergeBuilderPlans(base, local, latest.plan, choices);
  const running = latest.turns?.some(turn => turn.status === "running");
  return <section className="ab-plan-conflict" aria-label="方案冲突处理"><h3>方案已更新到 r{latest.revision}</h3><p>本地输入仍保留。不同字段会合并，同一字段冲突请逐项选择。确认后先检查草稿，再保存。</p>
    {running ? <p role="status">远端回合仍在执行，请完成后重新检查。</p> : null}
    {comparison.conflicts.map(field => <fieldset key={field}><legend>{builderFieldLabels[field]}</legend><strong>本地修改</strong><pre>{Array.isArray(local[field]) ? local[field].join("、") || "未配置" : local[field] || "未配置"}</pre><strong>最新方案</strong><pre>{Array.isArray(latest.plan[field]) ? latest.plan[field].join("、") || "未配置" : latest.plan[field] || "未配置"}</pre><label><input type="radio" name={`merge-${field}`} checked={choices[field] === "local"} disabled={disabled || running} onChange={() => setChoices(previous => ({ ...previous, [field]: "local" }))} />保留本地{builderFieldLabels[field]}</label><label><input type="radio" name={`merge-${field}`} checked={choices[field] === "latest"} disabled={disabled || running} onChange={() => setChoices(previous => ({ ...previous, [field]: "latest" }))} />使用最新{builderFieldLabels[field]}</label></fieldset>)}
    {!comparison.conflicts.length ? <p>没有同字段冲突，可保留双方修改。</p> : null}
    <details><summary>查看合并后相对最新方案的差异</summary><AgentBuilderPlanDiff before={latest.plan} after={merged.plan} /></details>
    <button type="button" className="btn btn-sm" disabled={disabled || running || Boolean(merged.conflicts.length)} onClick={() => onResolve(choices)}>采用合并草稿</button>
    <button type="button" className="btn btn-ghost btn-sm" disabled={disabled} onClick={onRefresh}>重新检查冲突</button>
    <button type="button" className="btn btn-ghost btn-sm" disabled={disabled || running} onClick={() => onResolve({}, true)}>放弃本地修改，采用最新方案</button>
  </section>;
}
