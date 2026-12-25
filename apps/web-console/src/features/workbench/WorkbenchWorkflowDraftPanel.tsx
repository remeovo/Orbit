import { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { WorkflowDraft } from "@orbit/workflow-core";
import { fetchWorkflowDraft, saveWorkflowDraftRemote } from "../../api/workflows";
import { Button } from "../../components/beui/components/motion/button/base";
import { UnsavedChangesDialog } from "../../components/feedback/UnsavedChangesDialog";
import { getErrorMessage } from "../../lib/errors/error-factory";
import { WorkflowQuickFields } from "../workflow/editor/WorkflowQuickFields";
import { WorkbenchWorkflowHistory } from "./WorkbenchWorkflowHistory";
import { WorkbenchWorkflowTrial } from "./WorkbenchWorkflowTrial";

/** 编辑当前会话关联的原草稿，并按工作台事件刷新 Agent 的修改。 */
export function WorkbenchWorkflowDraftPanel({ id, busy, sequence, onDirtyChange, onClose, onOpenCanvas, onAskAgent }: {
  id: string; busy: boolean; sequence: number; onDirtyChange: (dirty: boolean) => void;
  onClose: () => void; onOpenCanvas: () => void; onAskAgent: () => void;
}) {
  const [latest, setLatest] = useState<WorkflowDraft>();
  const [edit, setEdit] = useState<WorkflowDraft>();
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [view, setView] = useState<"draft" | "trial" | "history">("draft");
  const [starting, setStarting] = useState(false);
  const dirty = Boolean(edit);
  const draft = edit ?? latest;
  const stale = edit && latest && edit.revision !== latest.revision;
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false); }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (busy || working) return;
    let disposed = false;
    void fetchWorkflowDraft(id).then(draft => { if (!disposed) setLatest(draft); }, cause => { if (!disposed) setError(getErrorMessage(cause)); });
    return () => { disposed = true; };
  }, [id, busy, working, sequence, refresh]);

  async function save() {
    if (!edit || busy || working || stale) return false;
    if (!edit.name.trim() || edit.nodes.some((node, index) => node.label !== latest?.nodes[index]?.label && !node.label.trim())) {
      setError("流程名称和节点名称不能为空。");
      return false;
    }
    setWorking(true);
    setError("");
    try {
      const saved = await saveWorkflowDraftRemote(id, edit.revision, { ...edit, name: edit.name.trim() });
      setLatest(saved);
      setEdit(undefined);
      return true;
    } catch (cause) {
      setError(getErrorMessage(cause));
      return false;
    } finally { setWorking(false); }
  }
  function refreshDraft() { setError(""); setRefresh(value => value + 1); }
  function discard() { setEdit(undefined); refreshDraft(); }

  return <aside className="workbench-workflow-panel" aria-label="Workflow 草稿">
    <header className="orbit-drawer-header"><h2>{{ draft: "Workflow 草稿", trial: "Workflow 试跑", history: "Workflow 运行历史" }[view]}</h2><Button variant="ghost" size="icon" aria-label="关闭草稿" disabled={working || starting} onClick={() => dirty ? setConfirm(true) : onClose()}><X size={18} /></Button></header>
    {latest ? <WorkbenchWorkflowTrial draft={latest} open={view === "trial"} busy={busy} starting={starting} onStartingChange={setStarting}
      onRefreshDraft={refreshDraft} onBack={() => setView("draft")} onHistory={() => setView("history")} /> : null}
    {view === "history" ? <WorkbenchWorkflowHistory workflowId={id} onBack={() => setView("draft")} /> : null}
    {view === "trial" && error ? <p role="alert" className="px-4 py-2 text-sm text-destructive">{error}</p> : null}
    {view === "draft" ? <>
      <div className="orbit-drawer-body grid min-w-0 content-start gap-4">
        {confirm ? <UnsavedChangesDialog busy={busy || working} onCancel={() => setConfirm(false)} onDiscard={onClose}
          onSave={() => { void save().then(saved => { if (saved) onClose(); else setConfirm(false); }); }} /> : null}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        {stale ? <p role="alert" className="text-sm text-destructive">草稿已有新修订。放弃当前编辑后可读取最新内容。</p> : null}
        {!draft && !error ? <p role="status" className="text-sm text-muted-foreground">正在读取草稿…</p> : null}
        {!draft && error ? <Button variant="outline" size="sm" onClick={discard}>重新读取</Button> : null}
        {draft ? <>
          <WorkflowQuickFields draft={draft} disabled={busy || working} onChange={setEdit} />
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={!dirty || busy || working || Boolean(stale)} onClick={() => void save()}>{working ? "保存中…" : "保存草稿修改"}</Button>
            {dirty ? <Button variant="ghost" size="sm" disabled={working} onClick={discard}>放弃修改</Button> : null}
            <span className="text-xs text-muted-foreground">修订 {latest?.revision ?? draft.revision}</span>
          </div>
        </> : null}
      </div>
      <footer className="orbit-drawer-footer flex-wrap">
        <Button variant="outline" size="sm" disabled={!latest || busy || dirty || working} onClick={onAskAgent}>让 Agent 调整</Button>
        <Button variant="ghost" size="sm" disabled={!latest || dirty || working} onClick={onOpenCanvas}>打开画布</Button>
        <Button variant="ghost" size="sm" disabled={dirty || working} onClick={() => setView("history")}>运行历史</Button>
        <Button variant="outline" size="sm" disabled={!latest || busy || dirty || working} onClick={() => setView("trial")}>试跑已保存草稿</Button>
      </footer>
    </> : null}
  </aside>;
}
