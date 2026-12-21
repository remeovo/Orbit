import { useEffect, useState } from "react";
import { assertWorkflowInputBudget } from "@orbit/workflow-core";
import type { AgentSpace, BrowserIdentitySession, SpaceWorkflowBinding, SpaceWorkflowRunReference, SpaceWorkflowRunSelection } from "@orbit/runtime-contracts";
import { requestJson } from "../../api/client";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { useTenantTask } from "../tenant-skills/use-tenant-task";
import { TenantRunPanel } from "../tenant-workflows/TenantRunPanel";

/** 从对话提交显式 Workflow 输入，运行详情仍走组织 Workflow 权限。 */
export function SpaceWorkflowRunPanel({ space, session, onSessionInvalid, busy, runs, onStart }: {
  space?: AgentSpace; session: BrowserIdentitySession; onSessionInvalid: () => void; busy: boolean;
  runs: SpaceWorkflowRunReference[]; onStart: (name: string, selection: SpaceWorkflowRunSelection) => Promise<void>;
}) {
  const { run, error } = useTenantTask(onSessionInvalid);
  const [items, setItems] = useState<{ spaceId: string; versions: SpaceWorkflowBinding[] }>();
  const [versionId, setVersionId] = useState("");
  const [inputs, setInputs] = useState("{}");
  const [inputError, setInputError] = useState("");
  const [selectedRun, setSelectedRun] = useState("");
  const spaceId = space?.id;
  const canRun = (space?.role === "owner" || space?.role === "runner") && session.permissions.includes("workflow.run");
  const catalog = items?.spaceId === spaceId ? items?.versions : undefined;
  const version = catalog?.find(item => item.versionId === versionId);
  const chosenRun = runs.find(item => item.runId === selectedRun) ?? runs.at(-1);
  const label = (item: SpaceWorkflowBinding) => `${item.name} · v${item.version}`;
  function load() {
    setItems(undefined);
    if (spaceId) void run(async signal => {
      const { data } = await requestJson<{ data: SpaceWorkflowBinding[] }>(`/api/organization-agent-spaces/${encodeURIComponent(spaceId)}/workflows`, { signal }, session);
      if (!signal.aborted) setItems({ spaceId, versions: data });
    }, true);
  }
  useEffect(load, [spaceId]);
  return <div className="space-y-3">
    {space ? <section className="space-y-2" aria-label="发起空间 Workflow">
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      {catalog?.length === 0 ? <p className="text-xs text-muted-foreground">当前空间暂无绑定的 Workflow。</p> : null}
      {Boolean(catalog?.length) && canRun ? <form className="grid gap-2 text-sm" onSubmit={event => {
        event.preventDefault();
        if (busy || !version) return;
        setInputError("");
        let value: unknown;
        try { value = JSON.parse(inputs); assertWorkflowInputBudget(value); }
        catch { setInputError("运行输入需要是有效的 JSON 对象，且需符合 Workflow 输入大小限制。"); return; }
        setSelectedRun("");
        void onStart(label(version), { versionId, inputs: value as Record<string, unknown> });
      }}>
        <WorkspaceSelect aria-label="运行 Workflow 版本" value={versionId} disabled={busy} onValueChange={setVersionId}>
          <option value="">选择固定版本</option>
          {catalog?.map(item => <option key={item.versionId} value={item.versionId}>{label(item)}</option>)}
        </WorkspaceSelect>
        <label className="grid gap-1 text-xs">运行输入 JSON（组织可见）<textarea aria-label="空间 Workflow 输入 JSON"
          className="min-w-0 rounded-md border border-border bg-background p-2" rows={2} value={inputs} disabled={busy} onChange={event => setInputs(event.target.value)} /></label>
        {inputError ? <p role="alert" className="text-xs text-destructive">{inputError}</p> : null}
        <Button size="sm" variant="primary" type="submit" disabled={busy || !version}>运行 Workflow</Button>
      </form> : null}
      {Boolean(catalog?.length) && !canRun ? <p className="text-xs text-muted-foreground">当前角色可以查看，运行需要空间 Owner 或 Runner 权限。</p> : null}
      <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={load}>刷新绑定版本</Button>
    </section> : null}
    {chosenRun ? <>
      {runs.length > 1 ? <WorkspaceSelect aria-label="当前对话的 Workflow 运行" value={chosenRun.runId} onValueChange={setSelectedRun}>
        {runs.map(item => <option key={item.runId} value={item.runId}>{label(item)} · {item.runId.slice(0, 8)}</option>)}
      </WorkspaceSelect> : null}
      <div className="break-all [&_pre]:whitespace-pre-wrap"><TenantRunPanel key={chosenRun.runId} runId={chosenRun.runId} session={session} onSessionInvalid={onSessionInvalid} /></div>
    </> : null}
  </div>;
}
