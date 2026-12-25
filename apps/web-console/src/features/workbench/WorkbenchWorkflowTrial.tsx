import { useId, useRef, useState, type FormEvent } from "react";
import type { WorkflowDraft } from "@orbit/workflow-core";
import { ApiRequestError, startWorkflowRun } from "../../api/index";
import { Button } from "../../components/beui/components/motion/button/base";
import { getErrorMessage } from "../../lib/errors/error-factory";
import { collectWorkflowInputs, workflowInputFields, WorkflowInputControl } from "../workflow/runs/components/WorkflowInputControl";
import { WorkbenchRunDetails } from "./WorkbenchRunDetails";

/** 从对话侧栏试跑已保存的草稿并查看本次结果。 */
export function WorkbenchWorkflowTrial({ draft, open, busy, starting, onStartingChange, onRefreshDraft, onBack, onHistory }: {
  draft: WorkflowDraft; open: boolean; busy: boolean; starting: boolean;
  onStartingChange: (starting: boolean) => void; onRefreshDraft: () => void; onBack: () => void; onHistory: () => void;
}) {
  const formId = useId();
  const submitting = useRef(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [conflictRevision, setConflictRevision] = useState<number>();
  const [runId, setRunId] = useState<string>();
  const [showResult, setShowResult] = useState(false);
  const stale = conflictRevision === draft.revision;
  const fields = workflowInputFields(draft.nodes);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || stale || submitting.current) return;
    setError("");
    let inputs: Record<string, unknown>;
    try {
      inputs = collectWorkflowInputs(fields, Object.fromEntries(fields.map(field => [field.id, values[JSON.stringify([field.id, field.dataType])] ?? ""])));
    } catch (cause) {
      setError(getErrorMessage(cause, { source: "input" }));
      return;
    }
    submitting.current = true;
    onStartingChange(true);
    try {
      const run = await startWorkflowRun({ workflowId: draft.id, mode: "draft", expectedRevision: draft.revision, inputs });
      setRunId(run.id);
      setShowResult(true);
    } catch (cause) {
      if (cause instanceof ApiRequestError && cause.code === "WORKFLOW_REVISION_CONFLICT") setConflictRevision(draft.revision);
      else setError(getErrorMessage(cause));
    } finally {
      submitting.current = false;
      onStartingChange(false);
    }
  }

  if (!open) return null;
  if (showResult && runId) return <>
    <WorkbenchRunDetails key={runId} runId={runId} active />
    <footer className="orbit-drawer-footer flex-wrap">
      <Button variant="ghost" size="sm" onClick={onBack}>返回草稿</Button>
      <Button variant="ghost" size="sm" onClick={onHistory}>运行历史</Button>
      <Button variant="outline" size="sm" onClick={() => setShowResult(false)}>返回试跑输入</Button>
    </footer>
  </>;
  return <>
    <form id={formId} className="orbit-drawer-body grid min-w-0 content-start gap-3" noValidate onSubmit={event => void start(event)}>
      <h3 className="text-sm font-medium">试跑输入 <span className="ml-2 text-xs font-normal text-muted-foreground">修订 {draft.revision}</span></h3>
      {fields.map(field => {
        const key = JSON.stringify([field.id, field.dataType]);
        return <WorkflowInputControl key={key} field={field} disabled={starting} value={values[key] ?? ""}
          onChange={value => setValues(current => ({ ...current, [key]: value }))} />;
      })}
      {fields.length === 0 ? <p className="text-sm text-muted-foreground">这份草稿可以直接运行。</p> : null}
      {stale ? <div className="grid justify-items-start gap-2">
        <p role="alert" className="text-sm text-destructive">草稿已更新，请读取最新修订后再试跑。</p>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onRefreshDraft}>读取最新草稿</Button>
      </div> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </form>
    <footer className="orbit-drawer-footer flex-wrap">
      <Button variant="ghost" size="sm" disabled={starting} onClick={onBack}>返回草稿</Button>
      <Button variant="ghost" size="sm" disabled={starting} onClick={onHistory}>运行历史</Button>
      {runId ? <Button variant="ghost" size="sm" disabled={starting} onClick={() => setShowResult(true)}>上次试跑</Button> : null}
      <Button type="submit" form={formId} variant="outline" size="sm" disabled={busy || starting || stale}>{starting ? "正在启动…" : "开始试跑"}</Button>
    </footer>
  </>;
}
