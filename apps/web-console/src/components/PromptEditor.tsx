import { Button } from "./beui/components/motion/button/base";
import { useEffect, useRef, useState } from "react";

/** 长提示词支持扩大编辑；两处共用同一份值，关闭展开窗口不丢输入。 */
export function PromptEditor({ id, value, onChange, maxLength, placeholder }: {
  id: string; value: string; onChange: (value: string) => void; maxLength: number; placeholder?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (expanded) dialog.current?.showModal(); }, [expanded]);
  return <div className="prompt-editor">
    <textarea id={id} className="input agent-code-input" rows={Math.min(14, Math.max(7, value.split("\n").length))} value={value} maxLength={maxLength} placeholder={placeholder} onChange={event => onChange(event.target.value)} />
    <div className="prompt-editor-tools"><span>{value.length}/{maxLength}</span><Button variant="ghost" size="sm" type="button" className="btn btn-ghost btn-sm" onClick={() => setExpanded(true)}>展开编辑</Button></div>
    {expanded ? <dialog ref={dialog} className="prompt-editor-dialog" onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }} onCancel={() => setExpanded(false)} aria-label="展开编辑职责提示词"><header><h2>职责提示词</h2><Button variant="primary" size="sm" type="button" className="btn btn-primary" onClick={() => setExpanded(false)}>完成编辑</Button></header><textarea autoFocus aria-label="职责提示词全文" className="input" value={value} maxLength={maxLength} placeholder={placeholder} onChange={event => onChange(event.target.value)} /><p className="draft-sub">{value.length}/{maxLength} · 完成编辑后仍需保存配置。</p></dialog> : null}
  </div>;
}
