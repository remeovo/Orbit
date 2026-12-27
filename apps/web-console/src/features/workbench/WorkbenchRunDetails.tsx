import { useEffect, useRef, useState } from "react";
import { isTerminalWorkflowRunStatus, WORKFLOW_TOOL_RECONCILIATION_REQUIRED, workflowRunReplayBlock, type WorkflowDraft, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { cancelWorkflowRun, fetchWorkflowRunDefinition, recoverWorkflowRun, resumeWorkflowRun } from "../../api/index";
import { Button } from "../../components/beui/components/motion/button/base";
import { getErrorMessage } from "../../lib/errors/error-factory";
import { WorkflowRunInterruptCard, type WorkflowRunInterruptDecision } from "../workflow/runs/components/WorkflowRunInterruptCard";
import { WorkflowRunRecoveryCard } from "../workflow/runs/components/WorkflowRunRecoveryCard";
import { WorkflowRunTraceLinks } from "../workflow/runs/components/WorkflowRunTraceLinks";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { WorkbenchRunOutput } from "./WorkbenchRunOutput";
import { formatRunDuration, WorkbenchRunTimeline } from "./WorkbenchRunTimeline";
import { useWorkbenchRun, workbenchRunStatuses as statuses } from "./use-workbench-run";
import "./workbench-run.css";

/** 展示运行的固定定义，并在侧栏和抽屉里处理本次运行的审批或取消。 */
export function WorkbenchRunDetails({ runId, active, onReplay, replayDisabled }: { runId: string; active: boolean; onReplay?: () => void; replayDisabled?: boolean }) {
  const { run, error, refresh, applySnapshot } = useWorkbenchRun(runId, active);
  const submitting = useRef(false);
  const [request, setRequest] = useState<"approval" | "cancel" | "recovery">();
  const [controlError, setControlError] = useState("");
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
  const waiting = run?.status === "waiting" ? run.waiting?.waiting : undefined;
  const recovery = run?.status === "waiting" ? run.waiting?.recovery : undefined;
  const needsReconciliation = recovery?.kind === "tool-reconciliation" || run?.error?.code === WORKFLOW_TOOL_RECONCILIATION_REQUIRED;
  const replayBlock = run && workflowRunReplayBlock(run);
  const canCancel = active && run && !isTerminalWorkflowRunStatus(run.status);

  async function control(kind: "approval" | "cancel" | "recovery", submit: () => Promise<WorkflowRunSnapshot>) {
    if (error || submitting.current) return;
    submitting.current = true;
    setRequest(kind);
    setControlError("");
    try {
      applySnapshot(await submit());
    } catch (cause) {
      setControlError(getErrorMessage(cause));
      refresh();
    } finally {
      submitting.current = false;
      setRequest(undefined);
    }
  }

  function decide(decision: WorkflowRunInterruptDecision) {
    if (!active || waiting?.kind !== "approval" || waiting.interruptId !== decision.interruptId) return;
    void control("approval", () => resumeWorkflowRun(runId, decision));
  }

  const pending = run && (run.status === "queued" || run.status === "running");
  const duration = run?.startedAt !== undefined && run.finishedAt !== undefined ? formatRunDuration(Math.max(0, run.finishedAt - run.startedAt)) : undefined;
  const detail = error && !run ? "读取失败" : needsReconciliation ? "结果待核对" : recovery?.kind === "model-retry" ? "等待重试模型" : recovery?.kind ? "等待重试" : recovery ? "运行中断" : run?.status === "waiting" && !waiting ? "运行已暂停" : run ? statuses[run.status] : "读取中";
  return <div className="orbit-drawer-body workbench-run-details grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-5" data-drawer-no-drag>
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="font-medium">{detail}{run && definition ? <span className="ml-2 text-xs font-normal text-muted-foreground">{run.mode === "production" ? "版本" : "修订"} {definition.revision}</span> : null}</p>
        {canCancel ? <Button variant="outline" size="sm" disabled={Boolean(error || request)}
          onClick={() => void control("cancel", () => cancelWorkflowRun(runId))}>{request === "cancel" ? "正在取消…" : "取消本次运行"}</Button> : null}
        {active && onReplay && !replayBlock && run?.mode === "draft" && isTerminalWorkflowRunStatus(run.status) ? <Button variant="outline" size="sm"
          disabled={Boolean(error || request || replayDisabled)} onClick={onReplay}>按原输入复跑</Button> : null}
      </div>
      <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <p className="min-w-0">运行 ID <code className="ml-1 font-mono [overflow-wrap:anywhere]">{runId}</code></p>
        {duration ? <span className="tabular-nums">总耗时 {duration}</span> : null}
      </div>
    </div>
    {error ? <ErrorNotice message={error} onRetry={refresh} /> : null}
    {controlError ? <ErrorNotice message={controlError} /> : null}
    {run?.error && run.error.code !== "RUNTIME_CANCELLED" ? <p role="status" className="rounded-lg border border-destructive/25 p-3 text-sm text-destructive [overflow-wrap:anywhere]">{run.error.message}（{run.error.code}）</p> : null}
    {replayBlock && !recovery && !needsReconciliation ? <p role="status">{replayBlock}</p> : null}
    {run ? <>
      {active && recovery ? <WorkflowRunRecoveryCard run={run} definition={definition} disabled={Boolean(error || request)}
        pending={request === "recovery"} onRecover={() => void control("recovery", () => recoverWorkflowRun(runId, recovery.id))} /> : null}
      {active && waiting?.kind === "approval" ? <WorkflowRunInterruptCard key={waiting.interruptId} run={run}
        decisionPending={request === "approval"} disabled={Boolean(error || request === "cancel")} onResume={decide} /> : null}
      <div>
        <WorkbenchRunTimeline run={run} definition={definition} />
        {definitionFailed ? <p className="mt-2 text-xs text-muted-foreground">暂时无法读取运行时保存的节点名称。</p> : null}
        {run.status === "waiting" && !waiting && !recovery ? <p className="mt-2 text-xs text-muted-foreground">{run.waiting?.reason}</p> : null}
      </div>
      <WorkflowRunTraceLinks traces={run.traces} />
      {run.output !== undefined ? <WorkbenchRunOutput output={run.output} /> : <section className="rounded-xl border border-border bg-card p-4">
        <h3 className="mb-2 text-sm font-semibold">输出结果</h3>
        <p role="status" className="text-sm text-muted-foreground">{pending ? "正在执行，结果将在这里更新。" : "尚无输出结果。"}</p>
      </section>}
    </> : null}
  </div>;
}
