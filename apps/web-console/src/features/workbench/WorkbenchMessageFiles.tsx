import { useMessages } from "../../components/beui/lib/i18n";
import { workspaceMessageFilesMessages as messages } from "../settings/lib/workspace-messages";
import { useEffect, useId, useState } from "react";
import { Download, FileText, Paperclip, X } from "lucide-react";
import type { WorkbenchFile } from "@orbit/runtime-contracts";
import { workbenchFileUrl } from "../../api/workbench";
import { Button } from "../../components/beui/components/motion/button/base";

const sizeLabel = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

/** 未发送文件只在当前草稿中预览，移除时释放本地图片 URL。 */
export function DraftFileCard({ file, disabled, onRemove }: { file: File; disabled: boolean; onRemove: () => void }) {
  const t = useMessages("workspaceMessageFiles", messages);
  const [preview, setPreview] = useState("");
  useEffect(() => {
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <li className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/30 p-1.5 pl-2 text-xs">
    {preview ? <img src={preview} className="size-9 rounded object-cover" alt="" /> : <FileText size={18} className="shrink-0 text-muted-foreground" aria-hidden />}
    <div className="min-w-0 flex-1"><p className="truncate font-medium" title={file.name}>{file.name}</p><p className="text-muted-foreground">{sizeLabel(file.size)}</p></div>
    <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0" disabled={disabled} aria-label={t("remove", { name: file.name })} onClick={onRemove}><X size={14} /></Button>
  </li>;
}

/** 复用回复的输入工具栏，点击选择文件或在输入框粘贴、拖放。 */
export function WorkbenchFilePicker({ disabled, onFiles }: { disabled: boolean; onFiles: (files: File[]) => void }) {
  const t = useMessages("workspaceMessageFiles", messages);
  const id = useId();
  return <>
    <input id={id} className="hidden" type="file" multiple disabled={disabled} onChange={event => {
      onFiles(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = "";
    }} />
    <Button type="button" variant="ghost" size="icon" disabled={disabled} title={t("add")} aria-label={t("add")}
      onClick={() => document.getElementById(id)?.click()}><Paperclip size={16} /></Button>
  </>;
}

function TextFilePreview({ url }: { url: string }) {
  const t = useMessages("workspaceMessageFiles", messages);
  const [content, setContent] = useState<string>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    void fetch(url, { signal: request.signal }).then(response => {
      if (!response.ok) throw new Error("文件读取失败");
      return response.text();
    }).then(setContent).catch(() => { if (!request.signal.aborted) setError(true); });
    return () => request.abort();
  }, [url]);
  return <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded bg-muted/50 p-2 text-xs [overflow-wrap:anywhere]">{error ? t("failed") : content ?? t("loading")}</pre>;
}

/** 已发送附件可以从原消息展开图片或文本、下载原件。 */
export function WorkbenchMessageFiles({ files, sessionId }: { files: WorkbenchFile[]; sessionId: string }) {
  const t = useMessages("workspaceMessageFiles", messages);
  return <ul aria-label={t("attachments")} className="grid min-w-0 gap-1.5">
    {files.map(file => {
      const url = workbenchFileUrl(sessionId, file.id);
      return <li key={file.id} className="min-w-0 rounded-lg border border-border bg-muted/25 p-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          {file.kind === "image" ? <img src={`${url}?preview=1`} alt="" className="size-9 shrink-0 rounded object-cover" /> : <FileText size={16} aria-hidden className="shrink-0 text-muted-foreground" />}
          <div className="min-w-0 flex-1"><p className="truncate font-medium" title={file.name}>{file.name}</p><p className="text-muted-foreground">{sizeLabel(file.bytes)}{file.kind === "file" && !file.textChunks ? ` · ${t("original")}` : ""}</p></div>
          <a href={url} download={file.name} aria-label={t("download", { name: file.name })} className="grid size-7 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"><Download size={15} /></a>
        </div>
        {file.kind === "text" || file.kind === "image" ? <SentFilePreview url={url} file={file} /> : null}
      </li>;
    })}
  </ul>;
}

function SentFilePreview({ url, file }: { url: string; file: WorkbenchFile }) {
  const t = useMessages("workspaceMessageFiles", messages);
  const [open, setOpen] = useState(false);
  return <details className="mt-1" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer rounded px-1.5 py-1 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">{file.kind === "image" ? t("viewImage") : t("viewText")}</summary>
    {open && (file.kind === "image" ? <img src={`${url}?preview=1`} alt={file.name} className="max-h-80 w-full rounded object-contain" /> : <TextFilePreview url={url} />)}
  </details>;
}
