import { useEffect, useState } from "react";
import type { BrowserIdentitySession, SpaceWorkflowBinding, SpaceWorkflowVersionPage } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "../../api/client";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { useTenantTask } from "../tenant-skills/use-tenant-task";

/** 在组织空间详情中显示固定 Workflow 版本，Owner 可管理绑定。 */
export function OrganizationSpaceWorkflows({ path, session, canManage, onSessionInvalid }: {
  path: string; session: BrowserIdentitySession; canManage: boolean; onSessionInvalid: () => void;
}) {
  const { run, busy, error } = useTenantTask(onSessionInvalid);
  const [bound, setBound] = useState<SpaceWorkflowBinding[]>();
  const [available, setAvailable] = useState<SpaceWorkflowVersionPage>({ items: [] });
  const [selected, setSelected] = useState("");
  const endpoint = `${path}/workflows`;
  const catalog = `${path}/available-workflow-versions`;
  const readCatalog = async (signal: AbortSignal, cursor?: string) => {
    const query = cursor ? `?${new URLSearchParams({ cursor })}` : "";
    const { data } = await requestJson<{ data: SpaceWorkflowVersionPage }>(catalog + query, { signal }, session);
    if (!signal.aborted) setAvailable(current => cursor ? { ...data, items: [...current.items, ...data.items] } : data);
  };
  const refresh = async (signal: AbortSignal) => {
    const { data } = await requestJson<{ data: SpaceWorkflowBinding[] }>(endpoint, { signal }, session);
    if (signal.aborted) return;
    setBound(data);
    if (canManage) await readCatalog(signal);
  };
  useEffect(() => { void run(refresh, true); }, [canManage]);
  const update = (method: "POST" | "DELETE", versionId: string) => void run(async signal => {
    if (method === "POST") await requestJson(endpoint, { ...jsonRequest(method, { versionId }), signal }, session);
    else await requestJson(`${endpoint}/${encodeURIComponent(versionId)}`, { ...jsonRequest(method, {}), signal }, session);
    if (signal.aborted) return;
    setSelected("");
    await refresh(signal);
  }, true);
  return <section className="tenant-card" aria-label="空间 Workflow">
    <div className="space-heading"><h3>空间 Workflow</h3><button type="button" disabled={busy}
      onClick={() => { setSelected(""); void run(refresh, true); }}>刷新 Workflow</button></div>
    {error ? <p role="alert" className="tenant-error">{error}</p> : null}
    {!bound ? !error && <p role="status">正在加载 Workflow…</p> : bound.length ? <ul className="space-rows">{bound.map(item => <li key={item.versionId}>
      <span>{item.name} · v{item.version}</span>
      {canManage ? <button type="button" disabled={busy} aria-label={`移出 ${item.name} · v${item.version}`}
        onClick={() => update("DELETE", item.versionId)}>移出</button> : null}
    </li>)}</ul> : <p>此空间暂无已绑定的 Workflow。</p>}
    {canManage && bound ? <form className="space-inline" onSubmit={event => { event.preventDefault(); if (selected) update("POST", selected); }}>
      <label>已发布 Workflow<WorkspaceSelect aria-label="已发布 Workflow" value={selected} disabled={busy || !available.items.length} onValueChange={setSelected}>
        <option value="">{available.items.length ? "选择要加入的版本" : "暂无可加入的版本"}</option>
        {available.items.map(item => <option key={item.versionId} value={item.versionId}>{item.name} · v{item.version}</option>)}
      </WorkspaceSelect></label>
      <button disabled={busy || !selected}>加入 Workflow</button>
      {available.nextCursor ? <button type="button" disabled={busy} onClick={() => void run(signal => readCatalog(signal, available.nextCursor), true)}>
        加载更多版本</button> : null}
    </form> : null}
  </section>;
}
