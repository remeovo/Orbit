import { workspaceAttachmentsMessages as messages } from "../../features/settings/lib/workspace-messages";
import { useMessages } from "../../components/beui/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Paperclip, X } from "lucide-react";
import { WORKBENCH_ATTACHMENT_LIMITS, type WorkbenchAttachment } from "@orbit/runtime-contracts";
import { workbenchApi } from "../../api/workbench";
import { Button } from "../../components/beui/components/motion/button/base";
import { getErrorMessage, UserInputError } from "../../lib/errors/error-factory";

/** 输入框附近管理会话JSON附件；包正文只发送到附件端点，不拼进聊天消息。 */
export function WorkbenchAttachments({ sessionId, busy, sequence, ensureSession, onUploaded, onPreview, onRemoved }: { sessionId?: string; sequence: number; busy: boolean; ensureSession: () => Promise<string>; onUploaded: (item: WorkbenchAttachment) => void; onPreview: (item: Extract<WorkbenchAttachment, { kind: "workflow" }>) => void; onRemoved: (id: string) => void }) {
  const t = useMessages("workspaceAttachments", messages);
  const [items, setItems] = useState<WorkbenchAttachment[]>([]), [working, setWorking] = useState(false), [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null), generation = useRef(0), request = useRef(0), currentSession = useRef(sessionId); currentSession.current = sessionId;
  useEffect(() => {
    const epoch = ++generation.current, fetched = ++request.current; setItems([]); setError("");
    if (sessionId) void workbenchApi.attachments(sessionId).then(rows => { if (epoch === generation.current && fetched === request.current) setItems(rows); }).catch(cause => { if (epoch === generation.current && fetched === request.current) setError(getErrorMessage(cause)); });
    return () => { generation.current++; };
  }, [sessionId]);
  useEffect(() => {
    if (!sessionId || busy || working) return;
    const epoch = generation.current, fetched = ++request.current;
    void workbenchApi.attachments(sessionId).then(rows => { if (epoch === generation.current && fetched === request.current) setItems(rows); }).catch(cause => { if (epoch === generation.current && fetched === request.current) setError(getErrorMessage(cause)); });
  }, [sequence, busy]);
  async function upload(selected?: File) {
    if (!selected || busy || working) return;
    const initial = currentSession.current, epoch = generation.current;
    let target = initial;
    setWorking(true); setError("");
    try {
      if (!selected.name.toLowerCase().endsWith(".json") || selected.size > WORKBENCH_ATTACHMENT_LIMITS.maxBytes) throw new UserInputError(t("invalidFile"));
      let content: unknown;
      try { content = JSON.parse(await selected.text()); } catch { throw new UserInputError(t("invalidJson")); }
      const kind = content && typeof content === "object" && ("schemaVersion" in content || "nodes" in content || "edges" in content) ? "workflow" : "skill";
      target = await ensureSession();
      const attachment = await workbenchApi.uploadAttachment(target, selected.name, kind, content);
      if (currentSession.current !== target && !(currentSession.current === initial && epoch === generation.current)) return;
      request.current++;
      setItems(rows => [...rows.filter(item => item.id !== attachment.id), attachment]); onUploaded(attachment);
    } catch (cause) { if (currentSession.current === target || currentSession.current === initial && epoch === generation.current) setError(getErrorMessage(cause)); }
    finally { setWorking(false); if (file.current) file.current.value = ""; }
  }
  async function remove(item: WorkbenchAttachment) {
    setWorking(true); setError("");
    try { request.current++; await workbenchApi.removeAttachment(item.sessionId, item.id); if (currentSession.current === item.sessionId) { request.current++; setItems(rows => rows.filter(row => row.id !== item.id)); onRemoved(item.id); } }
    catch (cause) { if (currentSession.current === item.sessionId) setError(getErrorMessage(cause)); } finally { setWorking(false); }
  }
  return <div className="mb-2 grid min-w-0 gap-2" aria-label={t("group")}>
    <input type="file" ref={file} accept=".json,application/json" className="hidden" aria-label={t("choose")} onChange={event => void upload(event.target.files?.[0])} />
    <div className="flex flex-wrap items-center gap-2"><Button variant="ghost" size="sm" disabled={busy || working} onClick={() => file.current?.click()}><Paperclip size={14} />{working ? t("working") : t("add")}</Button><small className="text-muted-foreground">{t("hint")}</small></div>
    {items.map(item => <div key={item.id} className="flex min-w-0 items-center gap-2 rounded-lg border border-border p-2 text-xs">
      <span className="min-w-0 flex-1 truncate" title={`${item.name} · ${item.id}`}>{item.name} · {item.kind === "workflow" ? item.workflowName : `${item.skillName} @${item.version}`}{item.importedAt ? ` · ${t("imported")}` : item.kind === "skill" ? ` · ${t("validated")}` : ""}</span>
      {item.kind === "workflow" ? <Button variant="ghost" size="sm" disabled={busy || working} aria-label={`${t("preview")} · ${item.name}`} onClick={() => onPreview(item)}>{t("preview")}</Button> : null}
      <Button variant="ghost" size="icon" disabled={busy || working} aria-label={t("remove", { name: item.name })} onClick={() => void remove(item)}><X size={14} /></Button>
    </div>)}
    {error ? <p role="alert" className="break-words text-sm text-destructive">{error}</p> : null}
  </div>;
}
