import { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { WorkbenchAttachment, WorkbenchWorkflowImportPreview } from "@orbit/runtime-contracts";
import { workbenchApi } from "../../api/workbench";
import { Button } from "../../components/beui/components/motion/button/base";
import { getErrorMessage } from "../../lib/errors/error-factory";

/** 会话附件的结构和发布诊断，以及明确的导入确认入口。 */
export function WorkbenchWorkflowImportPanel({ attachment, sequence, busy, onClose, onImport, onOpenDraft }: {
  attachment: Extract<WorkbenchAttachment, { kind: "workflow" }>;
  sequence: number; busy: boolean; onClose: () => void;
  onImport: () => Promise<boolean>; onOpenDraft: (id: string) => void;
}) {
  const [preview, setPreview] = useState<WorkbenchWorkflowImportPreview>();
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const labels = new Map(preview?.nodes.map(node => [node.id, node.label]));
  const importedId = preview?.workflowId;
  useEffect(() => {
    if (busy) return;
    let current = true;
    setError("");
    void workbenchApi.workflowAttachmentPreview(attachment.sessionId, attachment.id)
      .then(result => { if (current) setPreview(result); })
      .catch(cause => { if (current) { setPreview(undefined); setError(getErrorMessage(cause)); } });
    return () => { current = false; };
  }, [attachment.sessionId, attachment.id, busy, sequence]);

  async function importDraft() {
    setSubmitting(true);
    try { await onImport(); }
    finally { setSubmitting(false); }
  }

  return <aside className="workbench-workflow-panel" aria-label="Workflow 导入预览">
    <header className="orbit-drawer-header">
      <h2>Workflow 导入预览</h2>
      <Button variant="ghost" size="icon" aria-label="关闭导入预览" onClick={onClose}><X size={18} /></Button>
    </header>
    <div className="orbit-drawer-body grid min-w-0 content-start gap-4 break-words">
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {!preview && !error ? <p role="status" className="text-sm text-muted-foreground">正在读取导入预览…</p> : null}
      {preview ? <>
        <div className="grid gap-1">
          <h3 className="font-semibold">{preview.attachment.workflowName}</h3>
          <p className="text-xs text-muted-foreground">{preview.attachment.name}</p>
          {preview.summary ? <p className="text-sm">{preview.summary}</p> : null}
        </div>
        <section aria-label="图结构" className="grid gap-2 text-sm">
          <h3 className="font-medium">{preview.nodes.length} 个节点 · {preview.edges.length} 条连线</h3>
          <ol className="list-inside list-decimal space-y-1">
            {preview.nodes.map((node, index) => <li key={`${node.id}:${index}`}>{node.label} <span className="text-muted-foreground">· {node.type}</span></li>)}
          </ol>
          {preview.edges.length ? <ul aria-label="连线" className="space-y-1 text-muted-foreground">
            {preview.edges.map(({ id, source, target }, index) => <li key={`${id}:${index}`}>{labels.get(source.nodeId) ?? source.nodeId} ({source.portId}) → {labels.get(target.nodeId) ?? target.nodeId} ({target.portId})</li>)}
          </ul> : null}
        </section>
        <section aria-label="发布前校验" className="grid gap-1 text-sm">
          <h3 className="font-medium">{preview.publishable ? "发布前校验通过" : "发布前需要修复"}</h3>
          {preview.diagnostics.length ? <ul className="list-inside list-disc space-y-1">
            {preview.diagnostics.map(({ code, message, location, severity }, index) => <li className={severity === "error" ? "text-destructive" : "text-muted-foreground"} key={`${code}:${index}`}>
              {"nodeId" in location ? `${labels.get(location.nodeId) ?? location.nodeId} · ` : ""}{message}
            </li>)}
          </ul> : null}
        </section>
      </> : null}
    </div>
    {preview ? <footer className="orbit-drawer-footer">
      {importedId ? <Button size="sm" onClick={() => onOpenDraft(importedId)}>编辑已导入草稿</Button>
        : preview.attachment.importedAt ? <p className="text-sm text-muted-foreground">关联草稿已删除。请移除此附件，再重新上传并导入。</p>
          : <Button size="sm" disabled={busy || submitting} onClick={() => void importDraft()}>{preview.publishable ? "确认导入草稿" : "导入待修复草稿"}</Button>}
    </footer> : null}
  </aside>;
}
