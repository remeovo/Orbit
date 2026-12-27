import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import type { WorkflowRunCenterItem } from "@orbit/runtime-contracts";
import { isTerminalWorkflowRunStatus, WORKFLOW_TOOL_RECONCILIATION_REQUIRED, workflowRunReplayBlock, type WorkflowDraft, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { cancelWorkflowRun, createWorkflowRunEventStream, fetchWorkflowRun, fetchWorkflowRunDefinition, recoverWorkflowRun, resumeWorkflowRun } from "../../../../api/workflows";
import { retryWorkflowRun } from "../../../../api/workflow-run-center";
import { Button } from "../../../../components/beui/components/motion/button/base";
import { Drawer } from "../../../../components/beui/components/motion/drawer";
import { ErrorNotice } from "../../../../components/feedback/ErrorNotice";
import { WorkspaceDisclosure } from "../../../../components/controls/WorkspaceDisclosure";
import { getErrorMessage } from "../../../../lib/errors/error-factory";
import { selectRunTraces } from "../run-trace";
import { runModeLabels, runStatusLabels } from "../run-center-labels";
import { WorkflowRunRecoveryCard } from "./WorkflowRunRecoveryCard";
import { WorkflowRunTraceLinks } from "./WorkflowRunTraceLinks";
import { WorkflowRunInterruptCard } from "./WorkflowRunInterruptCard";

const nodeLabels = { pending: "等待", ready: "就绪", running: "运行中", waiting: "等待处理", succeeded: "成功", failed: "失败", skipped: "已跳过", cancelled: "已取消" };

function outputDiagnostics(details: unknown): string[] {
  if (!details || typeof details !== "object" || !("schemaDiagnostics" in details) || !Array.isArray(details.schemaDiagnostics)) return [];
  const issues: unknown[] = details.schemaDiagnostics;
  return issues.flatMap(issue => issue && typeof issue === "object" && "message" in issue && typeof issue.message === "string" ? [issue.message] : []);
}

/** 打开详情只观察这一条运行，控制动作继续走已有的 BFF 和 Runtime。 */
export function WorkflowRunCenterDetail({ item, onClose, onChanged, readOnly = false }: {
  item: WorkflowRunCenterItem;
  onClose: () => void;
  onChanged: (run: WorkflowRunSnapshot) => void;
  readOnly?: boolean;
}) {
  const id = item.id;
  const [run, setRun] = useState<WorkflowRunSnapshot>();
  const [definition, setDefinition] = useState<WorkflowDraft | null>();
  const [definitionError, setDefinitionError] = useState("");
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [confirming, setConfirming] = useState<"retry" | "cancel">();
  const [working, setWorking] = useState(false);
  const [revision, setRevision] = useState(0);
  const refresh = useRef<() => void>();
  const actionInFlight = useRef(false);
  const latestChange = useRef(onChanged);
  latestChange.current = onChanged;
  const terminal = run !== undefined && isTerminalWorkflowRunStatus(run.status);

  useEffect(() => {
    const controller = new AbortController();
    setDefinitionError("");
    void fetchWorkflowRunDefinition(id, controller.signal).then(next => {
      if (!controller.signal.aborted) setDefinition(next);
    }, error => { if (!controller.signal.aborted) setDefinitionError(getErrorMessage(error)); });
    return () => controller.abort();
  }, [id, revision]);

  useEffect(() => {
    if (terminal) return;
    const controller = new AbortController();
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      if (controller.signal.aborted || inFlight || actionInFlight.current) return;
      clearTimeout(timer);
      inFlight = true;
      try {
        const next = await fetchWorkflowRun(id, controller.signal);
        if (controller.signal.aborted || actionInFlight.current) return;
        setRun(next);
        setError("");
      } catch (error) {
        if (!controller.signal.aborted) setError(getErrorMessage(error));
      } finally {
        inFlight = false;
        if (!controller.signal.aborted) timer = setTimeout(() => void load(), 3_000);
      }
    }
    function schedule() {
      if (inFlight) return;
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 250);
    }
    refresh.current = schedule;
    void load();
    return () => { controller.abort(); clearTimeout(timer); refresh.current = undefined; };
  }, [id, terminal, revision]);

  const streamActive = Boolean(run && !terminal);
  useEffect(() => {
    if (!streamActive) return;
    const stream = createWorkflowRunEventStream({ runId: id, onEvent: event => {
      if (event.type === "run.status" || event.type === "run.waiting" || event.type === "node.status" || event.type === "run.output") refresh.current?.();
    } });
    return () => stream.close();
  }, [id, streamActive]);

  const act = useCallback(async (operation: () => Promise<WorkflowRunSnapshot>, retry = false) => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setWorking(true);
    setActionError("");
    try {
      const next = await operation();
      setConfirming(undefined);
      if (!retry) setRun(next);
      latestChange.current(next);
    } catch (error) {
      setActionError(getErrorMessage(error));
    } finally {
      actionInFlight.current = false;
      setWorking(false);
      refresh.current?.();
    }
  }, []);

  function retry() {
    const key = `orbit-workflow-retry:${id}`;
    void act(async () => {
      const requestId = sessionStorage.getItem(key) ?? crypto.randomUUID();
      sessionStorage.setItem(key, requestId);
      const result = await retryWorkflowRun(id, requestId);
      sessionStorage.removeItem(key);
      return result;
    }, true);
  }

  const status = run?.status ?? item.status;
  const recovery = status === "waiting" ? run?.waiting?.recovery : undefined;
  const needsReconciliation = recovery?.kind === "tool-reconciliation" || run?.error?.code === WORKFLOW_TOOL_RECONCILIATION_REQUIRED;
  const replayBlock = run && workflowRunReplayBlock(run);
  const canRetry = !replayBlock && run?.status === "failed" && run.mode === "production" && Boolean(run.versionId);
  const traces = useMemo(() => run ? selectRunTraces(run, [], definition ?? { nodes: [] }) : [], [run, definition]);
  return <Drawer open onOpenChange={open => { if (!open && !working) onClose(); }}
    className="orbit-detail-drawer orbit-config-drawer orbit-run-center-drawer" ariaLabel="Workflow 运行详情" labels={{ close: "关闭运行详情" }}>
    <header className="orbit-drawer-header">
      <h2>{item.workflowName}</h2>
      <Button variant="ghost" size="icon" aria-label="关闭详情" disabled={working} onClick={onClose}><X size={18} /></Button>
    </header>
    <div className="orbit-drawer-body orbit-run-center-detail" data-drawer-no-drag>
      <div className="orbit-run-center-detail-meta"><span className="orbit-run-center-status" data-status={status}>{needsReconciliation ? "结果待核对" : recovery?.kind === "model-retry" ? "等待重试模型" : recovery?.kind ? "等待重试" : recovery ? "运行中断" : runStatusLabels[status]}</span><span>{item.version === null ? runModeLabels[item.mode] : `v${item.version}`}</span><code title={id}>{id}</code></div>
      {error && <ErrorNotice message={error} onRetry={() => setRevision(value => value + 1)} />}
      {definitionError && <ErrorNotice message={definitionError} onRetry={() => setRevision(value => value + 1)} />}
      {actionError && <p role="alert" className="orbit-run-center-error">{actionError}</p>}
      {!run && !error && <p role="status">正在读取运行详情…</p>}
      {run && <>
        {run.error && <p role="status" className="orbit-run-center-error">{run.error.message} <code>{run.error.code}</code></p>}
        {replayBlock && !recovery && !needsReconciliation && <p role="status">{replayBlock}</p>}
        {!readOnly && <WorkflowRunInterruptCard run={run} decisionPending={working} onResume={decision => void act(() => resumeWorkflowRun(id, decision))} />}
        {!readOnly && recovery && <WorkflowRunRecoveryCard run={run} definition={definition} disabled={Boolean(working || confirming || error)} pending={working}
          onRecover={() => void act(() => recoverWorkflowRun(id, recovery.id))} />}
        {status === "waiting" && (readOnly || !recovery) && run.waiting?.waiting?.kind !== "approval" && <p role="status">{run.waiting?.reason ?? "运行正在等待输入。"}</p>}
        {traces.length > 0 && <section aria-label="节点执行"><h3>节点执行</h3><ul className="orbit-run-center-nodes">
          {traces.map(trace => <li key={trace.key}>
            <span>{trace.label}</span><span>{nodeLabels[trace.status] ?? trace.status}</span>
            {trace.error && <p>{trace.error.message}</p>}
            {outputDiagnostics(trace.error?.details).map((message, index) => <p key={index}>{message}</p>)}
          </li>)}
        </ul></section>}
        <WorkflowRunTraceLinks traces={run.traces} />
        <WorkspaceDisclosure label="运行输入"><pre>{JSON.stringify(run.inputs, null, 2)}</pre></WorkspaceDisclosure>
        {run.output !== undefined && <WorkspaceDisclosure label="运行输出" defaultOpen><pre>{JSON.stringify(run.output, null, 2)}</pre></WorkspaceDisclosure>}
        {!readOnly && (confirming && (confirming === "retry" ? canRetry : !terminal) ? <section className="orbit-run-center-confirm" aria-label={confirming === "retry" ? "确认重跑" : "确认取消运行"}>
          <p>{confirming === "retry" ? `使用 ${item.version === null ? "原发布版本" : `v${item.version}`} 和下方原输入启动一次新运行。` : "取消后，本次运行将停止。"}</p>
          {confirming === "retry" && <pre>{JSON.stringify(run.inputs, null, 2)}</pre>}
          <div className="orbit-run-center-actions"><Button size="sm" variant="outline" disabled={working} onClick={() => { setConfirming(undefined); setActionError(""); }}>返回详情</Button>
            <Button size="sm" disabled={working || (confirming === "cancel" && terminal)} onClick={() => { if (confirming === "retry") retry(); else void act(() => cancelWorkflowRun(id)); }}>{confirming === "retry" ? "确认重跑" : "确认取消运行"}</Button></div>
        </section> : <div className="orbit-run-center-actions">
          {canRetry && <Button size="sm" variant="outline" onClick={() => setConfirming("retry")}>使用原输入重跑</Button>}
          {!terminal && <Button size="sm" variant="outline" disabled={working} onClick={() => setConfirming("cancel")}>取消运行</Button>}
        </div>)}
      </>}
    </div>
  </Drawer>;
}
