import { useEffect, useState } from "react";
import { assertWorkflowInputBudget } from "@orbit/workflow-core";
import { SPACE_WORKFLOW_FILE_LIMIT, SPACE_WORKFLOW_FILES_INPUT, type AgentSpace, type AgentSpaceFile, type BrowserIdentitySession, type SpaceWorkflowBinding, type SpaceWorkflowRunReference, type SpaceWorkflowRunSelection } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "../../api/client";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { useTenantTask } from "../tenant-skills/use-tenant-task";
import { TenantRunPanel } from "../tenant-workflows/TenantRunPanel";
import { readSpaceCsv } from "./read-space-csv";

/** 从对话提交显式 Workflow 输入，运行详情仍走组织 Workflow 权限。 */
export function SpaceWorkflowRunPanel({ space, session, onSessionInvalid, busy, runs, onStart }: {
  space?: AgentSpace; session: BrowserIdentitySession; onSessionInvalid: () => void; busy: boolean;
  runs: SpaceWorkflowRunReference[]; onStart: (name: string, selection: SpaceWorkflowRunSelection) => Promise<void>;
}) {
  const { run, error, busy: updating } = useTenantTask(onSessionInvalid);
  const [items, setItems] = useState<{ spaceId: string; versions: SpaceWorkflowBinding[]; files: AgentSpaceFile[] }>();
  const [fileIds, setFileIds] = useState<string[]>([]);
  const [outputName, setOutputName] = useState("");
  const [versionId, setVersionId] = useState("");
  const [inputs, setInputs] = useState("{}");
  const [inputError, setInputError] = useState("");
  const [selectedRun, setSelectedRun] = useState("");
  const spaceId = space?.id;
  const canRun = (space?.role === "owner" || space?.role === "runner") && session.permissions.includes("workflow.run");
  const catalog = items?.spaceId === spaceId ? items?.versions : undefined;
  const files = items?.spaceId === spaceId ? items?.files : undefined;
  const canUpload = space?.role === "owner" || space?.role === "editor";
  const version = catalog?.find(item => item.versionId === versionId);
  const chosenRun = runs.find(item => item.runId === selectedRun) ?? runs.at(-1);
  const label = (item: SpaceWorkflowBinding) => `${item.name} · v${item.version}`;
  const path = spaceId ? `/api/organization-agent-spaces/${encodeURIComponent(spaceId)}` : "";
  async function loadResources(signal: AbortSignal) {
    if (!spaceId) return;
    const [{ data: versions }, { data }] = await Promise.all([
      requestJson<{ data: SpaceWorkflowBinding[] }>(`${path}/workflows`, { signal }, session),
      requestJson<{ data: AgentSpaceFile[] }>(`${path}/files`, { signal }, session),
    ]);
    if (signal.aborted) return;
    const available = data.filter(file => !file.trashed);
    setItems({ spaceId, versions, files: available });
    setFileIds(previous => previous.filter(id => available.some(file => file.id === id)));
  }
  function load() { if (spaceId) void run(loadResources, true); }
  useEffect(load, [spaceId]);
  return <div className="space-y-3">
    {space ? <section className="space-y-2" aria-label="发起空间 Workflow">
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      {canUpload ? <label className="grid gap-1 text-xs">上传 Workflow 输入 CSV
        <input type="file" accept=".csv,text/csv" className="min-w-0 max-w-full" disabled={busy || updating} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void run(async signal => {
            const csv = await readSpaceCsv(file);
            if (signal.aborted) return;
            await requestJson(`${path}/files`, { ...jsonRequest("POST", { name: file.name, csv }), signal }, session);
            await loadResources(signal);
          }, true);
        }} />
      </label> : null}
      {catalog?.length === 0 ? <p className="text-xs text-muted-foreground">当前空间暂无绑定的 Workflow。</p> : null}
      {Boolean(catalog?.length) && canRun ? <form className="grid gap-2 text-sm" onSubmit={event => {
        event.preventDefault();
        if (busy || updating || !version) return;
        setInputError("");
        let value: Record<string, unknown>;
        try { value = JSON.parse(inputs); assertWorkflowInputBudget(value); }
        catch { setInputError("运行输入需要是有效的 JSON 对象，且需符合 Workflow 输入大小限制。"); return; }
        if (fileIds.length && Object.hasOwn(value, SPACE_WORKFLOW_FILES_INPUT)) {
          setInputError("所选文件由空间填入 spaceFiles，请从 JSON 输入移除同名字段。");
          return;
        }
        const output = outputName.trim();
        if (output && (!/\.csv$/i.test(output) || /[/\\]/.test(output))) {
          setInputError("产物文件名须以 .csv 结尾，且不能包含路径。");
          return;
        }
        setSelectedRun("");
        void onStart(label(version), { versionId, inputs: value, ...(fileIds.length ? { fileIds } : {}), ...(output ? { outputName: output } : {}) });
      }}>
        <WorkspaceSelect aria-label="运行 Workflow 版本" value={versionId} disabled={busy} onValueChange={setVersionId}>
          <option value="">选择固定版本</option>
          {catalog?.map(item => <option key={item.versionId} value={item.versionId}>{label(item)}</option>)}
        </WorkspaceSelect>
        <label className="grid gap-1 text-xs">运行输入 JSON<textarea aria-label="空间 Workflow 输入 JSON"
          className="min-w-0 rounded-md border border-border bg-background p-2" rows={2} value={inputs} disabled={busy} onChange={event => setInputs(event.target.value)} /></label>
        {files?.length ? <fieldset className="min-w-0 space-y-1" disabled={busy || updating}>
          <legend className="text-xs">文件输入（spaceFiles，最多 {SPACE_WORKFLOW_FILE_LIMIT} 份）</legend>
          <div className="max-h-28 space-y-1 overflow-y-auto">{files.map(file => {
            const checked = fileIds.includes(file.id);
            return <label key={file.id} className="flex items-start gap-2 text-xs">
              <input type="checkbox" checked={checked} disabled={!checked && fileIds.length >= SPACE_WORKFLOW_FILE_LIMIT}
                onChange={event => setFileIds(event.currentTarget.checked ? [...fileIds, file.id] : fileIds.filter(id => id !== file.id))} />
              <span className="min-w-0 break-all">{file.name}</span>
            </label>;
          })}</div>
        </fieldset> : null}
        <label className="grid gap-1 text-xs">CSV 产物文件名（可选）
          <input className="min-w-0 rounded-md border border-border bg-background p-2" placeholder="report.csv" value={outputName}
            onChange={event => setOutputName(event.currentTarget.value)} disabled={busy || updating} maxLength={120} />
        </label>
        {inputError ? <p role="alert" className="text-xs text-destructive">{inputError}</p> : null}
        <Button size="sm" variant="primary" type="submit" disabled={busy || updating || !version}>运行 Workflow</Button>
      </form> : null}
      {Boolean(catalog?.length) && !canRun ? <p className="text-xs text-muted-foreground">当前角色可以查看，运行需要空间 Owner 或 Runner 权限。</p> : null}
      <Button size="sm" variant="ghost" type="button" disabled={busy || updating} onClick={load}>刷新版本和文件</Button>
    </section> : null}
    {chosenRun ? <>
      {runs.length > 1 ? <WorkspaceSelect aria-label="当前对话的 Workflow 运行" value={chosenRun.runId} onValueChange={setSelectedRun}>
        {runs.map(item => <option key={item.runId} value={item.runId}>{label(item)} · {item.runId.slice(0, 8)}</option>)}
      </WorkspaceSelect> : null}
      <div className="break-all [&_pre]:whitespace-pre-wrap"><TenantRunPanel key={chosenRun.runId} runId={chosenRun.runId} session={session} onSessionInvalid={onSessionInvalid} /></div>
    </> : null}
  </div>;
}
