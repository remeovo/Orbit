import type { AgentSpaceFile } from "@orbit/runtime-contracts";
import { FileSpreadsheet, X } from "lucide-react";

/** Shows exactly which stored files will be authorized when the prompt is sent. */
export function SpacePromptFiles({ files, inputIds, disabled, onRemove, hint }: {
  files: AgentSpaceFile[]; inputIds: string[]; disabled: boolean; onRemove: (id: string) => void; hint: string;
}) {
  return <div className="mb-2 space-y-1.5" aria-label="本轮文件">
    <ul className="flex flex-wrap gap-1.5">{inputIds.map((id, index) => {
      const file = files.find(item => item.id === id);
      return <li key={id} className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-border bg-muted/60 py-0.5 pl-2 pr-1 text-xs">
        <FileSpreadsheet size={14} className="shrink-0" aria-hidden="true" />
        {inputIds.length === 2 ? <span className="shrink-0 text-muted-foreground">{index ? "上期" : "本期"}</span> : null}
        <span className="truncate" title={file?.name}>{file?.name ?? "文件已不可用"}</span>
        <button type="button" className="grid size-6 shrink-0 place-items-center rounded hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring" disabled={disabled}
          aria-label={`从本轮移除 ${file?.name ?? "不可用文件"}`} onClick={() => onRemove(id)}><X size={13} aria-hidden="true" /></button>
      </li>;
    })}</ul>
    {hint ? <p className="text-xs text-muted-foreground" role="status">{hint}</p> : null}
  </div>;
}
