import { useEffect, useState } from "react";
import type { AgentSpaceMember, AgentSpaceRole, BrowserIdentitySession, OrganizationAgentSpace, OrganizationAgentSpaceDetail } from "@orbit/runtime-contracts";
import { ApiRequestError, jsonRequest, requestJson } from "../../api/client";
import { useTenantTask } from "../tenant-skills/use-tenant-task";
import { OrganizationSpaceFiles } from "./OrganizationSpaceFiles";
import { OrganizationSpaceWorkflows } from "./OrganizationSpaceWorkflows";
import "./agent-spaces.css";

const root = "/api/organization-agent-spaces";
const roleLabel: Record<AgentSpaceRole, string> = { owner: "管理员", viewer: "查看者", editor: "编辑者", runner: "运行者" };
type IdentityProps = { session: BrowserIdentitySession; onSessionInvalid: () => void };

/** Shows the current organization's authorized spaces and member controls. */
export function OrganizationAgentSpacesPage({ session, onSessionInvalid, onChat, workflowEnabled, filesEnabled }: IdentityProps & {
  onChat?: (spaceId: string) => void; workflowEnabled?: boolean; filesEnabled?: boolean;
}) {
  const { run, busy, error } = useTenantTask(onSessionInvalid);
  const [items, setItems] = useState<OrganizationAgentSpace[]>([]);
  const [selected, setSelected] = useState("");
  const [loaded, setLoaded] = useState(false);
  const canManage = session.permissions.includes("space.manage");
  const load = async (signal: AbortSignal) => {
    const { data } = await requestJson<{ data: OrganizationAgentSpace[] }>(root, { signal }, session);
    if (signal.aborted) return;
    setItems(data);
    setSelected(current => data.some(item => item.id === current) ? current : data[0]?.id ?? "");
    setLoaded(true);
  };
  useEffect(() => { void run(load, true); }, []);
  const space = items.find(item => item.id === selected);
  return <main className="tenant-layout agent-spaces">
    <aside aria-label="组织空间列表">
      <h1>组织空间</h1>
      {items.map(item => <button key={item.id} type="button" aria-pressed={item.id === selected} onClick={() => setSelected(item.id)}>
        {item.name}<span className="tenant-skill-row">{roleLabel[item.role]}</span>
      </button>)}
      {canManage ? <form onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const name = new FormData(form).get("name");
        void run(async signal => {
          const { data } = await requestJson<{ data: OrganizationAgentSpace }>(root, { ...jsonRequest("POST", { name }), signal }, session);
          if (signal.aborted) return;
          form.reset();
          setItems(current => [...current, data].sort((a, b) => a.name.localeCompare(b.name, "zh-CN")));
          setSelected(data.id);
          setLoaded(true);
        }, true);
      }}>
        <label>新空间名称<input name="name" required maxLength={80} /></label>
        <button disabled={busy}>创建空间</button>
      </form> : null}
      <button type="button" disabled={busy} onClick={() => void run(load, true)}>刷新空间</button>
      <small>我的账号 ID <code>{session.user.subject}</code></small>
    </aside>
    <div>
      {error ? <p role="alert" className="tenant-error">{error}</p> : null}
      {space && onChat ? <button type="button" onClick={() => onChat(space.id)}>在空间中新建对话</button> : null}
      {space ? <OrganizationSpaceMembers key={space.id} id={space.id} session={session} onSessionInvalid={onSessionInvalid} workflowEnabled={workflowEnabled} filesEnabled={filesEnabled}
        onUnavailable={() => {
          setItems(current => current.filter(item => item.id !== space.id));
          setSelected(current => current === space.id ? "" : current);
        }} /> : loaded && !error ? <section className="tenant-card"><h2>{items.length ? "选择组织空间" : "暂无可访问的组织空间"}</h2></section>
        : !error && <p role="status">正在加载组织空间…</p>}
    </div>
  </main>;
}

function OrganizationSpaceMembers({ id, session, onSessionInvalid, onUnavailable, workflowEnabled, filesEnabled }: IdentityProps & {
  id: string; onUnavailable: () => void; workflowEnabled?: boolean; filesEnabled?: boolean;
}) {
  const { run, busy, error } = useTenantTask(onSessionInvalid);
  const [detail, setDetail] = useState<OrganizationAgentSpaceDetail>();
  const [member, setMember] = useState<AgentSpaceMember>({ subject: "", role: "viewer" });
  const path = `${root}/${encodeURIComponent(id)}`;
  const refresh = async (signal: AbortSignal) => {
    const { data } = await requestJson<{ data: OrganizationAgentSpaceDetail }>(path, { signal }, session);
    if (!signal.aborted) setDetail(data);
  };
  const request = (change?: { subject: string; role: AgentSpaceMember["role"] | null }) => void run(async signal => {
    try {
      if (change) await requestJson(`${path}/members`, { ...jsonRequest("POST", change), signal }, session);
      await refresh(signal);
    } catch (reason) {
      if (!signal.aborted && reason instanceof ApiRequestError && reason.code === "SPACE_NOT_FOUND") onUnavailable();
      else throw reason;
    }
  }, true);
  useEffect(() => { request(); }, []);
  if (!detail) return <section className="tenant-card">
    {error ? <><p role="alert">{error}</p><button type="button" disabled={busy} onClick={() => request()}>重试</button></>
      : <p role="status">正在读取空间…</p>}
  </section>;
  return <>
    <header className="space-heading"><h2>{detail.name}</h2><button type="button" disabled={busy} onClick={() => request()}>刷新详情</button></header>
    {error ? <p role="alert" className="tenant-error">{error}</p> : null}
    {detail.role === "owner" ? <section className="tenant-card" aria-label="空间成员">
      <h3>空间成员</h3>
      <p>请让对方先登录 Orbit，再使用其账号 ID 分配空间权限。</p>
      <form className="space-inline" onSubmit={event => { event.preventDefault(); request(member); }}>
        <label>成员账号 ID<input value={member.subject} onChange={event => setMember({ ...member, subject: event.target.value })} required maxLength={200} /></label>
        <label>空间角色<select value={member.role} onChange={event => {
          const role = event.target.value;
          if (role === "viewer" || role === "editor" || role === "runner") setMember({ ...member, role });
        }}><option value="viewer">查看者</option><option value="editor">编辑者</option><option value="runner">运行者</option></select></label>
        <button disabled={busy}>保存成员权限</button>
      </form>
      {detail.members.length ? <ul className="space-rows">{detail.members.map(item => <li key={item.subject}>
        <span>{item.subject} · {roleLabel[item.role]}</span>
        <div className="tenant-actions">
          <button type="button" disabled={busy} onClick={() => setMember(item)}>编辑权限</button>
          <button type="button" disabled={busy} onClick={() => request({ subject: item.subject, role: null })}>移除</button>
        </div>
      </li>)}</ul> : <p>暂无单独授权的成员。</p>}
    </section> : <section className="tenant-card"><p>你的空间角色为{roleLabel[detail.role]}。</p></section>}
    {workflowEnabled && session.permissions.includes("workflow.read") ? <OrganizationSpaceWorkflows path={path} session={session}
      onSessionInvalid={onSessionInvalid} canManage={detail.role === "owner"} /> : null}
    {filesEnabled ? <OrganizationSpaceFiles path={path} session={session} onSessionInvalid={onSessionInvalid}
      canUpload={detail.role === "owner" || detail.role === "editor"} /> : null}
  </>;
}
