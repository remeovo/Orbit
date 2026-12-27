import { WORKFLOW_TOOL_RECONCILIATION_REQUIRED } from "@orbit/workflow-core";
import { Activity, ArrowUpRight } from "lucide-react";
import { Button } from "../../components/beui/components/motion/button/base";
import { useWorkbenchRun, workbenchRunStatuses } from "./use-workbench-run";

/** 在发起运行的回复下展示当前状态，详情沿用同一个运行抽屉。 */
export function WorkbenchRunReceipt({ id, title, initialStatus, active, onOpen }: {
  id: string; title: string; initialStatus?: string; active: boolean; onOpen: () => void;
}) {
  const { run, error, refresh } = useWorkbenchRun(id, active);
  const status = run?.status ?? initialStatus;
  const recovery = run?.waiting?.recovery;
  const needsReconciliation = recovery?.kind === "tool-reconciliation" || run?.error?.code === WORKFLOW_TOOL_RECONCILIATION_REQUIRED;
  const label = error ? "状态读取失败" : needsReconciliation ? "结果待核对" : recovery?.kind === "model-retry" ? "等待重试模型" : recovery?.kind ? "等待重试" : recovery ? "运行中断" : workbenchRunStatuses[status as keyof typeof workbenchRunStatuses] ?? "读取状态…";
  return <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-muted/25 py-1.5 pl-3 pr-1.5">
    <Activity size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
    <div className="min-w-0 flex-1"><p className="text-sm font-medium">{title}</p>
      <p role="status" data-run-status={status} className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className={`size-1.5 shrink-0 rounded-full ${error || status === "failed" ? "bg-destructive" : status === "succeeded" ? "bg-primary" : "bg-muted-foreground/60"}`} />{label}
      </p>
    </div>
    {error ? <Button variant="ghost" size="sm" onClick={refresh}>刷新</Button> : null}
    <Button variant="ghost" size="sm" onClick={onOpen}>查看结果 <ArrowUpRight size={13} aria-hidden="true" /></Button>
  </div>;
}
