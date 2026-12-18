import { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { WorkflowDraft } from "@orbit/workflow-core";
import { fetchWorkflowRunDefinition } from "../../api/index";
import { Drawer } from "../../components/beui/components/motion/drawer";
import { Button } from "../../components/beui/components/motion/button/base";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { WorkbenchRunOutput } from "./WorkbenchRunOutput";
import { formatRunDuration, WorkbenchRunTimeline } from "./WorkbenchRunTimeline";
import { useWorkbenchRun, workbenchRunStatuses as statuses } from "./use-workbench-run";
import "./workbench-run.css";

/** 展示已关联运行的快照和启动时固定的定义，供当前对话检查。 */
export function WorkbenchRunDrawer({ runId, active, onClose }: { runId: string; active: boolean; onClose: () => void }) {
  const { run, error, refresh } = useWorkbenchRun(runId, active);
  const [definition, setDefinition] = useState<WorkflowDraft | null>();
  const [definitionFailed, setDefinitionFailed] = useState(false);
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    setDefinition(undefined);
    setDefinitionFailed(false);
    void fetchWorkflowRunDefinition(runId).then(
      snapshot => { if (!disposed) setDefinition(snapshot); },
      () => { if (!disposed) setDefinitionFailed(true); },
    );
    return () => { disposed = true; };
  }, [active, runId]);
  const pending = run && (run.status === "queued" || run.status === "running");
  const duration = run?.startedAt !== undefined && run.finishedAt !== undefined ? formatRunDuration(Math.max(0, run.finishedAt - run.startedAt)) : undefined;
  const detail = error && !run ? "读取失败" : run ? statuses[run.status] : "读取中";
  return <Drawer open={active} onOpenChange={open => { if (!open) onClose(); }} className="orbit-detail-drawer orbit-config-drawer" ariaLabel="运行详情" labels={{ close: "关闭结果" }}>
    <header className="orbit-drawer-header">
      <h2>运行详情 <span className="ml-1 text-sm font-normal text-muted-foreground">· {detail}</span></h2>
      <Button variant="ghost" size="icon" aria-label="关闭结果" onClick={onClose}><X size={18} /></Button>
    </header>
    <div className="orbit-drawer-body grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-5" data-drawer-no-drag>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <p className="min-w-0">运行 ID <code className="ml-1 font-mono [overflow-wrap:anywhere]">{runId}</code></p>
        {duration ? <span className="tabular-nums">总耗时 {duration}</span> : null}
      </div>
      {error ? <ErrorNotice message={error} onRetry={refresh} /> : null}
      {run?.error ? <p role="status" className="rounded-lg border border-destructive/25 p-3 text-sm text-destructive [overflow-wrap:anywhere]">{run.error.message}（{run.error.code}）</p> : null}
      {run ? <>
        <div>
          <WorkbenchRunTimeline run={run} definition={definition} />
          {definitionFailed ? <p className="mt-2 text-xs text-muted-foreground">暂时无法读取运行时保存的节点名称。</p> : null}
          {run.status === "waiting" ? <p className="mt-2 text-xs text-muted-foreground">运行等待审批，请在对应工作流页面处理。</p> : null}
        </div>
        {run.output !== undefined ? <WorkbenchRunOutput output={run.output} /> : <section className="rounded-xl border border-border bg-card p-4">
          <h3 className="mb-2 text-sm font-semibold">输出结果</h3>
          <p role="status" className="text-sm text-muted-foreground">{pending ? "正在执行，结果将在这里更新。" : "尚无输出结果。"}</p>
        </section>}
      </> : null}
    </div>
  </Drawer>;
}
