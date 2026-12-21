import { useEffect, useState } from "react";
import type { AgentSpace, BrowserIdentitySession } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "../../api/client";
import { useTenantTask } from "../tenant-skills/use-tenant-task";
import { AgentSpaceDetailPanel } from "./AgentSpaceDetailPanel";
import "./agent-spaces.css";

const root = "/api/agent-spaces";

/** 列出自己的空间和获准访问的空间，切换时重新读取当前权限。 */
export function AgentSpacesPage({ session, onSessionInvalid, onChat }: { session: BrowserIdentitySession; onSessionInvalid: () => void; onChat: (spaceId: string) => void }) {
  const { run, error, busy } = useTenantTask(onSessionInvalid);
  const [items, setItems] = useState<AgentSpace[]>([]);
  const [selected, setSelected] = useState("");
  const load = async (signal: AbortSignal) => {
    const { data } = await requestJson<{ data: AgentSpace[] }>(root, { signal }, session);
    if (!signal.aborted) {
      setItems(data);
      setSelected(current => data.some(space => space.id === current) ? current : data[0]?.id ?? "");
    }
  };
  useEffect(() => { void run(load); }, []);
  const updateSpace = (id: string, space?: AgentSpace) => {
    setItems(current => current.flatMap(item => item.id === id ? space ? [space] : [] : [item]));
    if (!space) setSelected(current => current === id ? "" : current);
  };
  return <main className="tenant-layout agent-spaces">
    <aside aria-label="空间列表"><h1>Agent 空间</h1>
      {items.map(space => <button key={space.id} aria-pressed={selected === space.id} onClick={() => setSelected(space.id)}>
        {space.name}<span className="tenant-skill-row">{space.role === "owner" ? "我的空间" : "受邀 · " + space.role}</span>
      </button>)}
      <form onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const name = new FormData(form).get("name");
        void run(async signal => {
          const { data } = await requestJson<{ data: AgentSpace }>(root, { ...jsonRequest("POST", { name }), signal }, session);
          if (signal.aborted) return;
          form.reset(); await load(signal); if (!signal.aborted) setSelected(data.id);
        }, true);
      }}>
        <label>归属<select aria-label="归属" value="personal" disabled><option value="personal">个人</option></select></label>
        <label>新空间名称<input name="name" required maxLength={80} /></label>
        <button disabled={busy}>创建空间</button>
      </form>
      <button onClick={() => void run(load)}>刷新空间</button>
      <small>我的账号 ID <code>{session.user.subject}</code></small>
    </aside>
    <div>{error ? <p role="alert" className="tenant-error">{error}</p> : null}
      {selected ? <><button onClick={() => onChat(selected)}>在空间中新建对话</button>
        <AgentSpaceDetailPanel key={selected} id={selected} session={session} onSessionInvalid={onSessionInvalid} onSpaceChange={updateSpace} /></>
        : <section className="tenant-card"><h2>创建一个空间</h2><p>集中管理 Agent、CSV 和每次运行的产物。</p></section>}
    </div>
  </main>;
}
