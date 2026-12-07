import { Button } from "../beui/components/motion/button/base";
import { useEffect, useRef } from "react";

/** 离开编辑任务时提供明确选择；保存失败由原表单显示，窗口保持打开。 */
export function UnsavedChangesDialog({ onSave, onDiscard, onCancel, busy = false }: {
  onSave: () => void; onDiscard: () => void; onCancel: () => void; busy?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal();return () => dialog.current?.close(); }, []);
  return <dialog ref={dialog} className="unsaved-dialog" aria-labelledby="unsaved-title" onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }} onCancel={event => { event.preventDefault();if (!busy) onCancel(); }}>
    <h2 id="unsaved-title">有未保存的修改</h2><p>保存后离开，或放弃这次修改。保存失败时会保留输入。</p>
    <div className="ag-actions"><Button variant="primary" size="sm" type="button" className="btn btn-primary" disabled={busy} onClick={onSave}>{busy ? "保存中…" : "保存并离开"}</Button><Button variant="ghost" size="sm" type="button" className="btn btn-ghost" disabled={busy} onClick={onDiscard}>放弃修改</Button><Button variant="ghost" size="sm" type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>继续编辑</Button></div>
  </dialog>;
}
