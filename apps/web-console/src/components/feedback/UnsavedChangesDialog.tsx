import { Button } from "../beui/components/motion/button/base";
import { useEffect, useId, useRef } from "react";
import { useMessages } from "../beui/lib/i18n";

const messages = {
  title: "有未保存的修改",
  description: "保存后离开，或放弃这次修改。保存失败时会保留输入。",
  saving: "保存中…",
  save: "保存并离开",
  discard: "放弃修改",
  cancel: "继续编辑",
};

/** 离开编辑任务时提供明确选择；保存失败由原表单显示，窗口保持打开。 */
export function UnsavedChangesDialog({ onSave, onDiscard, onCancel, busy = false }: {
  onSave: () => void; onDiscard: () => void; onCancel: () => void; busy?: boolean;
}) {
  const t = useMessages("unsavedChanges", messages);
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal();return () => dialog.current?.close(); }, []);
  return <dialog ref={dialog} className="unsaved-dialog" aria-labelledby={titleId} onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }} onCancel={event => { event.preventDefault();if (!busy) onCancel(); }}>
    <h2 id={titleId}>{t("title")}</h2><p>{t("description")}</p>
    <div className="ag-actions"><Button variant="primary" size="sm" type="button" className="btn btn-primary" disabled={busy} onClick={onSave}>{t(busy ? "saving" : "save")}</Button><Button variant="ghost" size="sm" type="button" className="btn btn-ghost" disabled={busy} onClick={onDiscard}>{t("discard")}</Button><Button variant="ghost" size="sm" type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>{t("cancel")}</Button></div>
  </dialog>;
}
