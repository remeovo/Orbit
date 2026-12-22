import { useEffect, useState } from "react";
import { browserOrganizationContext, type AgentSpaceFile, type BrowserIdentitySession } from "@orbit/runtime-contracts";
import { ApiRequestError, jsonRequest, requestJson } from "../../api/client";
import { useTenantTask } from "../tenant-skills/use-tenant-task";
import { readSpaceCsv } from "./read-space-csv";

/** 使用当前组织的文件接口查看、上传和下载空间 CSV。 */
export function OrganizationSpaceFiles({ path, session, onSessionInvalid, canUpload }: {
  path: string; session: BrowserIdentitySession; onSessionInvalid: () => void; canUpload: boolean;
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
  const upload = (file: File) => void run(async signal => {
    const csv = await readSpaceCsv(file);
    if (signal.aborted) return;
    try {
      const { data } = await requestJson<{ data: AgentSpaceFile }>(endpoint, { ...jsonRequest("POST", { name: file.name, csv }), signal }, session);
      if (signal.aborted) return;
      setFiles(current => [data, ...(current ?? [])]);
      setQuery("");
    } catch (reason) {
      if (!signal.aborted && reason instanceof ApiRequestError && reason.status === 404) setFiles(undefined);
      throw reason;
    }
  }, true);
  const term = query.trim().toLowerCase();
  const matches = files?.filter(file => file.name.toLowerCase().includes(term)) ?? [];
  const scope = new URLSearchParams({ organizationContext: browserOrganizationContext(session) });

  return <section className="tenant-card" aria-label="空间文件">
    <div className="space-heading"><h3>空间文件</h3><button type="button" disabled={busy} onClick={refresh}>刷新文件</button></div>
    {error ? <p role="alert" className="tenant-error">{error}</p> : null}
    {canUpload && files ? <label>上传 CSV<input type="file" accept=".csv,text/csv" disabled={busy} onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (file) upload(file);
    }} /></label> : null}
    {!files ? !error && <p role="status">正在读取文件…</p>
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
