import { useEffect, useState } from "react";
import type { WorkflowDraft, WorkflowRunSnapshot } from "@orbit/workflow-core";
import { Button } from "../../../../components/beui/components/motion/button/base";

/** 两个运行入口共用的故障恢复说明和确认操作。 */
export function WorkflowRunRecoveryCard({ run, definition, disabled, pending, onRecover }: {
  run: WorkflowRunSnapshot;
  definition?: WorkflowDraft | null;
  disabled: boolean;
  pending?: boolean;
  onRecover: () => void;
}) {
  const nodeId = run.waiting?.nodeId;
  const recovery = run.waiting?.recovery;
  const node = definition?.nodes.find(node => node.id === nodeId);
  const label = node?.label ?? nodeId;
  const retryAt = recovery?.kind === "model-retry" ? recovery.retryAt : undefined;
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (retryAt === undefined || clock >= retryAt) return;
    const timer = setTimeout(() => setClock(Date.now()), Math.min(2_147_483_647, Math.max(0, retryAt - Date.now())));
    return () => clearTimeout(timer);
  }, [retryAt, clock]);
  if (recovery?.kind === "model-retry") {
    const coolingDown = retryAt !== undefined && retryAt > clock;
    return <section aria-label="模型故障恢复" className="grid gap-2 rounded-lg border border-border p-3 text-sm">
      <h3 className="font-semibold">{label ? `「${label}」等待重试模型` : "等待重试模型"}</h3>
      <p role="status">{run.waiting?.reason}</p>
      <p>{coolingDown ? `供应商要求等到 ${new Date(retryAt).toLocaleString()} 后再试。` : "重试会从此步骤继续，并保留已完成的结果。"}</p>
      <div><Button variant="outline" size="sm" disabled={disabled || coolingDown} onClick={onRecover}>{pending ? "正在重试…" : "重试模型步骤"}</Button></div>
    </section>;
  }
  if (recovery?.kind === "failed-branches") {
    const branches = node?.kind === "builtin" && node.type === "parallel" ? node.config.branches : [];
    const labels = recovery.branchIds.map(id => branches.find(branch => branch.id === id)?.label ?? id);
    return <section aria-label="并行分支恢复" className="grid gap-2 rounded-lg border border-border p-3 text-sm">
      <h3 className="font-semibold">{labels.join("、")}执行失败</h3>
      <p>重试后沿用原运行和已完成的分支结果。</p>
      <div><Button variant="outline" size="sm" disabled={disabled} onClick={onRecover}>{pending ? "正在重试…" : "重试失败分支"}</Button></div>
    </section>;
  }
  if (recovery?.kind === "tool-reconciliation") {
    return <section aria-label="外部写入核对" className="grid gap-2 rounded-lg border border-border p-3 text-sm">
      <h3 className="font-semibold">{label ? `「${label}」结果待核对` : "外部写入结果待核对"}</h3>
      <p role="status">{run.waiting?.reason}</p>
      <p>只有查到与原操作匹配的回执，才会继续本次运行。</p>
      <div><Button variant="outline" size="sm" disabled={disabled} onClick={onRecover}>{pending ? "正在核对…" : "核对外部记录"}</Button></div>
    </section>;
  }
  const failed = recovery?.kind === "failed-step";
  return <section aria-label={failed ? "失败步骤恢复" : "运行中断恢复"} className="grid gap-2 rounded-lg border border-border p-3 text-sm">
    <h3 className="font-semibold">{label ? (failed ? `「${label}」执行失败` : `在「${label}」中断`) : failed ? "步骤失败" : "运行中断"}</h3>
    <p>{failed ? "重试会沿用原运行和已保存的写入回执，从失败步骤继续。" : "继续原运行会保留已保存的结果。中断的步骤可能再次调用模型。"}</p>
    <div><Button variant="outline" size="sm" disabled={disabled} onClick={onRecover}>{pending ? "正在继续…" : failed ? "重试此步骤" : "继续运行"}</Button></div>
  </section>;
}
