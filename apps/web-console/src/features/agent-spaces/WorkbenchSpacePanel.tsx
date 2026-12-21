import { useState, type ReactNode } from "react";
import { ResizableSpaceRail } from "./ResizableSpaceRail";
import { Check, Download, FileSpreadsheet, FolderOpen, Plus } from "lucide-react";
import { AGENT_SPACE_CSV_BYTES } from "@orbit/runtime-contracts";
import { AttachmentUpload, type AttachmentUploadItem } from "../../components/beui/components/motion/attachment-upload";
import { Button } from "../../components/beui/components/motion/button/base";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/beui/components/motion/tabs";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import type { useWorkbenchSpace } from "./use-workbench-space";
import "./workbench-space.css";

const NO_ATTACHMENTS: AttachmentUploadItem[] = [];
const statuses = { running: "运行中", waiting: "待审批", succeeded: "已完成", failed: "失败" };
const runErrors: Record<string, string> = {
  SPACE_CSV_INVALID: "表格格式或数据有误。请检查表头和数值后重试。",
  SPACE_PLAN_INVALID: "未能确定处理方式。请写明要分组和汇总的列。",
  SPACE_RUN_CANCELLED: "已停止",
  SPACE_DELETE_REJECTED: "删除申请已拒绝",
  SPACE_PERMISSION_DENIED: "运行权限已变更",
  SPACE_AGENT_REMOVED: "运行期间 Agent 已解绑",
  SPACE_FILE_NOT_FOUND: "运行期间输入文件已不可用",
  SPACE_RUN_INTERRUPTED: "服务重启，本次运行已中断",
};

export type SpacePanelTab = "files" | "runs" | "workflow";

/** Permanent workbench rail for files, Agent selection, and run results. */
export function WorkbenchSpacePanel<T extends SpacePanelTab>({ id, name, space, sessionId, busy, tab, hidden, onTabChange, csv = true, workflow }: {
  id: string; name: string; space: ReturnType<typeof useWorkbenchSpace>; sessionId?: string; busy: boolean;
  tab: T; hidden: boolean; onTabChange: (tab: T) => void; csv?: boolean; workflow?: ReactNode;
}) {
  const titleId = `${id}-title`;
  const [bind, setBind] = useState("");
  const [uploadError, setUploadError] = useState("");
  const { detail, files, selection, saving, version, available } = space;
  const canRun = detail?.role === "owner" || detail?.role === "runner";
  const canUpload = detail?.role === "owner" || detail?.role === "editor";
  const editing = busy || saving;
  const pending = detail?.runs.filter(run => run.status === "waiting").length ?? 0;
  return <ResizableSpaceRail id={id} titleId={titleId} hidden={hidden}>
    <header className="flex min-w-0 items-center gap-3 px-4 py-3">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground"><FolderOpen size={17} aria-hidden="true" /></span>
      <div className="min-w-0"><p className="text-xs text-muted-foreground">Agent 空间</p><h2 id={titleId} className="truncate text-sm font-semibold" title={name}>{name}</h2></div>
    </header>
    <Tabs value={tab} onValueChange={onTabChange} variant="underline" className="orbit-agent-space-tabs">
      <TabsList aria-label="空间内容" className="w-full px-3">
        {csv ? <><TabsTrigger value="files">文件</TabsTrigger>
        <TabsTrigger value="runs">运行记录{pending ? ` (${pending} 待审批)` : ""}</TabsTrigger></> : null}
        {workflow ? <TabsTrigger value="workflow">Workflow</TabsTrigger> : null}
      </TabsList>
      <div className="orbit-agent-space-scroll">
        {workflow ? <TabsContent value="workflow">{workflow}</TabsContent> : null}
        {csv ? <>
        {space.error || uploadError ? <div className="mb-3 text-xs" role="alert"><p className="text-destructive">{uploadError || space.error}</p><Button size="sm" variant="ghost" onClick={() => { setUploadError(""); space.reload(); }}>刷新空间</Button></div> : null}
        {!detail ? !space.error && <p className="text-sm text-muted-foreground" role="status">正在读取空间…</p> : <>
          <TabsContent value="files" className="space-y-4">
            <section aria-label="运行 Agent" className="space-y-1.5 border-b border-border pb-2.5">
              <h3 className="text-xs font-medium">运行 Agent</h3>
              {detail.agents.length > 1 ? <WorkspaceSelect aria-label="运行 Agent" value={version?.versionId ?? ""} disabled={editing} onValueChange={space.setVersion}>
                <option value="">选择 Agent</option>{detail.agents.map(item => <option key={item.versionId} value={item.versionId}>{`${item.name} · v${item.version}`}</option>)}
              </WorkspaceSelect> : version ? <p className="text-sm text-muted-foreground">{version.name} · v{version.version}</p>
                : !available.length ? <p className="text-xs text-muted-foreground">在 Agent 页面发布一个已配置模型的版本，再加入此空间。</p> : null}
              {detail.organizationId && detail.role === "owner" && version ? <Button variant="outline" size="sm" disabled={saving}
                onClick={() => void space.removeVersion(version.versionId)}>移出所选 Agent</Button> : null}
              {available.length ? <div className="flex flex-wrap items-center gap-2 [&>button:first-child]:min-w-0 [&>button:first-child]:flex-1">
                <WorkspaceSelect aria-label="可加入的 Agent 版本" value={bind} onValueChange={setBind} disabled={editing}>
                  <option value="">选择已发布版本</option>{available.map(item => <option key={item.versionId} value={item.versionId}>{`${item.name} · v${item.version}`}</option>)}
                </WorkspaceSelect>
                <Button variant="outline" size="sm" disabled={!bind || editing} onClick={() => { const chosen = bind; setBind(""); void space.addVersion(chosen); }}>加入空间</Button>
              </div> : null}
            </section>
            <section className="space-y-2" aria-label="空间文件">
              {canUpload ? <AttachmentUpload value={NO_ATTACHMENTS} title={saving ? "正在更新空间…" : "拖放或选择文件"}
                description="表格任务支持 CSV · 单个文件 128 KiB"
                labels={{ input: "上传文件" }} accept=".csv,text/csv" multiple={false} maxFiles={1} maxFileSize={AGENT_SPACE_CSV_BYTES} disabled={editing}
                classNames={{ dropzone: "orbit-agent-space-upload" }}
                onFilesAdded={(_, items) => { setUploadError(""); if (items[0]) void space.upload(items[0]); }}
                onFilesRejected={(_, reason) => setUploadError(reason === "too-large" ? "文件不能超过 128 KiB。" : "每次上传一个文件。")}
              /> : null}
              {canRun ? <p className="text-xs leading-relaxed text-muted-foreground">{files.length ? "点文件名加入本轮。做环比时，先选本期，再选上期。" : "上传后直接在对话里输入要做的事。"}</p> : null}
              {files.length ? <ul className="divide-y divide-border">{files.map(file => {
                const index = selection.inputIds.indexOf(file.id);
                return <li key={file.id} className="flex min-w-0 items-center gap-1 py-1">
                  <button type="button" className="orbit-agent-space-file" aria-pressed={index >= 0} aria-label={`${index >= 0 ? "移出本轮" : "带入本轮"} ${file.name}`}
                    title={file.name} disabled={editing || !canRun || index < 0 && selection.inputIds.length >= 2} onClick={() => space.toggleFile(file.id)}>
                    <FileSpreadsheet size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1"><span className="block break-all">{file.name}</span>{file.runId ? <span className="block text-xs text-muted-foreground">生成的报表</span> : null}</span>
                    {index >= 0 ? <Check size={14} className="shrink-0" aria-hidden="true" /> : <Plus size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />}
                  </button>
                  <a className="orbit-agent-space-download" href={space.download(file.id)} download aria-label={`下载 ${file.name}`} title="下载"><Download size={15} aria-hidden="true" /></a>
                </li>;
              })}</ul> : null}
            </section>
          </TabsContent>
          <TabsContent value="runs" className="space-y-4">
            {detail.runs.length ? <ul aria-label="空间运行记录" className="grid gap-2">{detail.runs.map(run => {
              const binding = detail.agents.find(agent => agent.versionId === run.versionId);
              const output = files.find(file => file.id === run.outputId);
              return <li key={run.id} className="grid gap-1.5 rounded-lg border border-border bg-background p-3 text-sm">
                <p className="font-medium">{run.error === "SPACE_RUN_CANCELLED" ? "已停止" : statuses[run.status]}{run.sessionId && run.sessionId === sessionId ? <span className="text-xs font-normal text-muted-foreground"> · 当前对话</span> : null}</p>
                <p className="break-words text-xs text-muted-foreground">{binding ? `${binding.name} · v${binding.version}` : run.versionId}</p>
                <p className="break-words text-xs text-muted-foreground">输入 · {run.inputIds.map(id => detail.files.find(file => file.id === id)?.name ?? id).join("、")}</p>
                {run.error && run.error !== "SPACE_RUN_CANCELLED" ? <p className="text-xs" role="status">{runErrors[run.error] ?? run.error}</p> : null}
                {output ? <a className="inline-flex w-fit items-center gap-1.5 text-xs font-medium underline underline-offset-2" href={space.download(output.id)} download><Download size={14} aria-hidden="true" />下载报表</a> : null}
                {run.status === "waiting" ? <div className="grid gap-2 border-t border-border pt-2"><p className="break-words text-xs">申请删除 {detail.files.find(file => file.id === run.deleteId)?.name ?? run.deleteId}</p>{detail.role === "owner" ? <div className="flex flex-wrap gap-1.5">
                  <Button variant="outline" size="sm" disabled={saving} onClick={() => void space.decide(run.id, false)}>拒绝</Button>
                  <Button variant="primary" size="sm" disabled={saving} onClick={() => void space.decide(run.id, true)}>移入回收站</Button>
                </div> : null}</div> : null}
              </li>;
            })}</ul> : <p className="text-sm text-muted-foreground">从对话运行文件任务后，结果会列在这里。</p>}
            {detail.files.some(file => file.trashed) ? <section className="space-y-2 border-t border-border pt-3" aria-label="回收站"><h3 className="text-sm font-medium">回收站</h3>{detail.files.filter(file => file.trashed).map(file => <div key={file.id} className="flex items-center justify-between gap-2 text-sm"><span className="min-w-0 break-words">{file.name}</span><Button variant="outline" size="sm" disabled={saving} onClick={() => void space.restore(file.id)}>恢复</Button></div>)}</section> : null}
          </TabsContent>
        </>}
        </> : null}
      </div>
    </Tabs>
  </ResizableSpaceRail>;
}
