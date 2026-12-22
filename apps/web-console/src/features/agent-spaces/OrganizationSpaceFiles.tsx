import { useEffect, useState } from "react";
import { browserOrganizationContext, type AgentSpaceFile, type BrowserIdentitySession } from "@orbit/runtime-contracts";
import { requestJson } from "../../api/client";
import { useTenantTask } from "../tenant-skills/use-tenant-task";

/** 显示当前组织空间可下载的 CSV，刷新时由服务端重新校验空间访问权限。 */
export function OrganizationSpaceFiles({ path, session, onSessionInvalid }: {
  path: string; session: BrowserIdentitySession; onSessionInvalid: () => void;
}) {
  const { run, busy, error } = useTenantTask(onSessionInvalid);
  const [files, setFiles] = useState<AgentSpaceFile[]>();
  const [query, setQuery] = useState("");
  const endpoint = `${path}/files`;
  const refresh = () => void run(async signal => {
    setFiles(undefined);
    const { data } = await requestJson<{ data: AgentSpaceFile[] }>(endpoint, { signal }, session);
    if (!signal.aborted) setFiles(data.filter(file => !file.trashed));
  }, true);
  useEffect(refresh, [endpoint]);
  const term = query.trim().toLowerCase();
  const matches = files?.filter(file => file.name.toLowerCase().includes(term)) ?? [];
  const scope = new URLSearchParams({ organizationContext: browserOrganizationContext(session) });

  return <section className="tenant-card" aria-label="空间文件">
    <div className="space-heading"><h3>空间文件</h3><button type="button" disabled={busy} onClick={refresh}>刷新文件</button></div>
    {error ? <p role="alert" className="tenant-error">{error}</p>
      : !files ? <p role="status">正在读取文件…</p>
        : !files.length ? <p>空间暂无可下载的文件。</p> : <>
          <label>搜索文件名<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
          {matches.length ? <ul className="space-rows">{matches.map(file => <li key={file.id}>
            <span className="min-w-0 break-all">{file.name}<small>{file.workflowRunId ? "Workflow 产物" : file.runId ? "Agent 产物" : "上传文件"} · {file.size} B</small></span>
            <a className="shrink-0 underline underline-offset-2" href={`${endpoint}/${encodeURIComponent(file.id)}?${scope}`}
              download aria-label={`下载 ${file.name}`}>下载</a>
          </li>)}</ul> : <p role="status">没有匹配的文件。</p>}
        </>}
  </section>;
}
