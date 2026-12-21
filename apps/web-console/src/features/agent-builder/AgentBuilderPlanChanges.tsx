import { useState } from "react";
import { builderPlanDiff, builderUndoTarget, type AgentBuilderSession } from "@orbit/runtime-contracts";
import { AgentBuilderPlanDiff } from "./AgentBuilderPlanDiff";

/** 逐次撤销保留审计；确认时展示要恢复的字段，避免误回滚卡片。 */
export function AgentBuilderPlanChanges({ session, disabled, onUndo }: { session: AgentBuilderSession; disabled: boolean; onUndo: (id: string) => void }) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const target = builderUndoTarget(session.planChanges);
  if (!session.planChanges?.length) return null;
  return <details className="ab-plan-changes"><summary>方案修改记录 · {session.planChanges.length} 项</summary>
    <p>撤销只更新搭建方案；已保存的 Agent 卡片需另行保存。对话和记忆会保留。</p>
    {target ? <button type="button" className="btn btn-ghost btn-sm" disabled={disabled} onClick={() => setConfirmId(target.id)}>撤销最近一次方案修改</button> : <p>没有待撤销的修改。</p>}
    {target && confirmId === target.id ? <div className="ab-undo-preview" role="region" aria-label="撤销预览"><strong>确认恢复以下字段</strong><AgentBuilderPlanDiff before={session.plan} after={target.before} beforeLabel="当前方案" afterLabel="撤销后" /><button type="button" className="btn btn-sm" disabled={disabled} onClick={() => { setConfirmId(null); onUndo(target.id); }}>确认撤销</button><button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmId(null)}>继续保留</button></div> : null}
    {[...session.planChanges].reverse().map(change => <details key={change.id}><summary>r{change.revision} · {change.kind === "manual" ? "人工修改" : change.kind === "ai" ? "AI 修改" : "撤销修改"} · {builderPlanDiff(change.before, change.after).length} 个字段</summary><AgentBuilderPlanDiff before={change.before} after={change.after} />{change.revertedChangeId ? <small>撤销记录：{change.revertedChangeId}</small> : null}</details>)}
  </details>;
}
