import { useEffect, useRef, useState } from "react";
import { CalendarClock, Plus } from "lucide-react";
import type { WorkflowScheduleView } from "@orbit/runtime-contracts";
import type { WorkflowVersionSummary } from "../../../api/types";
import { workflowSchedulesApi } from "../../../api/workflow-schedules";
import { Button } from "../../../components/beui/components/motion/button/base";
import { Collapsible, CollapsibleContent, CollapsibleIndicator, CollapsibleTrigger } from "../../../components/beui/components/motion/collapsible";
import { ErrorNotice } from "../../../components/feedback/ErrorNotice";
import { getErrorMessage } from "../../../lib/errors/error-factory";
import { WorkflowScheduleCard } from "./WorkflowScheduleCard";
import { WorkflowScheduleForm } from "./WorkflowScheduleForm";
import "./workflow-schedules.css";

/** 在发布抽屉中管理当前 Workflow 的本地计划。 */
export function WorkflowSchedulesPanel({ workflowId, versions, onOpenRun }: {
  workflowId: string; versions: WorkflowVersionSummary[]; onOpenRun: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [plans, setPlans] = useState<WorkflowScheduleView[]>();
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [revision, setRevision] = useState(0);
  const requestIds = useRef(new Map<string, string>());

  const refresh = () => setRevision(value => value + 1);

  useEffect(() => {
    if (!open || busy || !versions.length) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const data = await workflowSchedulesApi.list(workflowId, controller.signal);
        if (!controller.signal.aborted) { setPlans(data); setReadError(""); }
      } catch (error) {
        if (!controller.signal.aborted) setReadError(getErrorMessage(error));
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => { void load(); }, 5_000);
      }
    };
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [busy, open, revision, versions.length, workflowId]);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setActionError("");
    try { await action(); return true; }
    catch (error) { setActionError(getErrorMessage(error)); return false; }
    finally { setBusy(false); refresh(); }
  }

  return <div className="workflow-schedules">
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="workflow-schedules-trigger" aria-label="定时运行">
        <span className="workflow-schedules-icon"><CalendarClock size={17} aria-hidden="true" /></span>
        <span>定时运行</span>
        {plans && plans.length > 0 && <span className="workflow-schedules-count" aria-hidden="true">{plans.length}</span>}
        <CollapsibleIndicator />
      </CollapsibleTrigger>
      <CollapsibleContent className="workflow-schedules-reveal" contentClassName="workflow-schedules-body">
        {!versions.length ? <p className="workflow-schedules-muted">发布首个版本后可创建定时计划。</p> : <>
          {readError && <ErrorNotice message={readError} onRetry={refresh} />}
          {actionError && !creating && <ErrorNotice message={actionError} />}
          {!plans && !readError && open && <p role="status" className="workflow-schedules-muted">正在读取计划…</p>}
          {plans?.length === 0 && !creating && <p className="workflow-schedules-muted">还没有定时计划。</p>}
          {plans?.map(plan => <WorkflowScheduleCard key={plan.id} plan={plan} busy={busy}
            version={versions.find(item => item.id === plan.versionId)?.version} onOpenRun={onOpenRun}
            onRun={() => void act(async () => {
              const requestId = requestIds.current.get(plan.id) ?? crypto.randomUUID();
              requestIds.current.set(plan.id, requestId);
              await workflowSchedulesApi.run(plan.id, requestId);
              requestIds.current.delete(plan.id);
            })}
            onToggle={() => void act(() => workflowSchedulesApi.update(plan.id, plan.status === "active" ? "paused" : "active"))}
            onRemove={() => act(async () => { await workflowSchedulesApi.remove(plan.id); requestIds.current.delete(plan.id); })} />)}
          {creating ? <WorkflowScheduleForm workflowId={workflowId} versions={versions} busy={busy} submissionError={actionError}
            onClose={() => { setCreating(false); setActionError(""); }}
            onSubmit={input => act(async () => { await workflowSchedulesApi.create(input); setCreating(false); })} />
            : plans && <Button className="workflow-schedules-add" type="button" size="sm" variant={plans.length ? "outline" : "primary"}
              disabled={busy} onClick={() => { setActionError(""); setCreating(true); }}><Plus size={15} aria-hidden="true" />新建定时计划</Button>}
          {plans && !creating && <p className="workflow-schedules-muted workflow-schedules-policy">本机服务运行时按计划启动。错过时间或上次未结束时跳过。</p>}
        </>}
      </CollapsibleContent>
    </Collapsible>
  </div>;
}
