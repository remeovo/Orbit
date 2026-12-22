import { useEffect, useState } from "react";
import type { AgentSpace, AgentSpaceFile, BrowserIdentitySession, SpaceWorkflowBinding, SpaceWorkflowRunReference, SpaceWorkflowRunSelection } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "../../api/client";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { useTenantTask } from "../tenant-skills/use-tenant-task";
import { TenantRunPanel } from "../tenant-workflows/TenantRunPanel";
import { readSpaceCsv } from "./read-space-csv";
import { SpaceWorkflowTaskForm } from "./SpaceWorkflowTaskForm";

/** 从对话提交显式 Workflow 输入，运行详情仍走组织 Workflow 权限。 */
export function SpaceWorkflowRunPanel({ space, session, onSessionInvalid, busy, runs, onStart }: {
  space?: AgentSpace; session: BrowserIdentitySession; onSessionInvalid: () => void; busy: boolean;
  runs: SpaceWorkflowRunReference[]; onStart: (name: string, selection: SpaceWorkflowRunSelection) => Promise<void>;
}) {
  const { run, error, busy: updating } = useTenantTask(onSessionInvalid);
  const [items, setItems] = useState<{ spaceId: string; versions: SpaceWorkflowBinding[]; files: AgentSpaceFile[] }>();
  const [versionId, setVersionId] = useState("");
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
      {catalog && catalog.length > 0 && canRun ? <>
        <div className="grid min-w-0 gap-1" role="group" aria-label="可运行任务">
          {catalog.map(item => <Button key={item.versionId} size="sm" className="min-w-0 justify-start"
            variant={item.versionId === versionId ? "secondary" : "ghost"} type="button"
            aria-pressed={item.versionId === versionId} disabled={busy || updating} onClick={() => setVersionId(item.versionId)}>
            <span className="truncate">{catalog.some(other => other.name === item.name && other.versionId !== item.versionId) ? label(item) : item.name}</span>
          </Button>)}
        </div>
        {version ? <SpaceWorkflowTaskForm key={version.versionId} binding={version} files={files ?? []} session={session}
          busy={busy || updating} onSessionInvalid={onSessionInvalid} onStart={selection => {
            setSelectedRun("");
            void onStart(label(version), selection);
          }} /> : null}
      </> : null}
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
