import { useEffect, useRef, useState } from "react";
import { agentBuilderApi as api } from "../../api/agent-builder";
import type { BuilderSessionLifecycle, BuilderSessionSummary } from "@orbit/runtime-contracts";
import { getErrorMessage } from "../../lib/errors/error-factory";
/** 历史管理独立加载摘要；用户明确操作后才变更生命周期。 */
export function AgentBuilderHistory({ busy, dirty, currentId, onSelect, onChanged, mode = "agent" }: { mode?: "agent" | "workflow"; busy: boolean; dirty: boolean; currentId?: string; onSelect: (id: string) => Promise<void>; onChanged: (id: string) => void }) {
  const [lifecycle, setLifecycle] = useState<BuilderSessionLifecycle>("active");
  const [search, setSearch] = useState(""); const [items, setItems] = useState<BuilderSessionSummary[]>([]);
  const [cursor, setCursor] = useState<string>(); const [loading, setLoading] = useState(false); const [error, setError] = useState("");
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  async function load(more = false) {
    const token = ++generation.current; setLoading(true); setError("");
    try { const page = await api.page({ lifecycle, search, mode, ...(more && cursor ? { cursor } : {}) }); if (token !== generation.current) return; setItems(previous => more ? [...previous, ...page.items] : page.items); setCursor(page.nextCursor); }
    catch (cause) { if (token === generation.current) setError(getErrorMessage(cause)); } finally { if (token === generation.current) setLoading(false); }
  }
  useEffect(() => { void load(); }, [lifecycle, mode]);
  async function change(item: BuilderSessionSummary, next: BuilderSessionLifecycle) {
    setLoading(true); setError("");
    try { await api.lifecycle(item.id, item.revision, next); onChanged(item.id); await load(); }
    catch (cause) { setError(getErrorMessage(cause)); } finally { setLoading(false); }
  }
  return <section className="ab-history" aria-label="历史会话管理">
    <form onSubmit={event => { event.preventDefault(); void load(); }}><input aria-label="搜索搭建历史" value={search} maxLength={100} placeholder="搜索设计名称" onChange={event => setSearch(event.target.value)} /><select aria-label="会话状态" value={lifecycle} disabled={loading} onChange={event => setLifecycle(event.target.value as BuilderSessionLifecycle)}><option value="active">进行中的设计</option><option value="archived">已归档</option><option value="deleted">最近删除</option></select><button type="submit" disabled={loading}>搜索</button></form>
    {error ? <p role="alert">{error}<button type="button" onClick={() => void load()}>重试</button></p> : null}
    {!items.length && !loading ? <p>这里还没有设计记录。</p> : null}
    <ul>{items.map(item => <li key={item.id}><button type="button" className="ab-history-open" aria-current={item.id === currentId ? "true" : undefined} disabled={busy || dirty || lifecycle === "deleted"} onClick={() => void onSelect(item.id)}><strong>{item.title}</strong><small>r{item.revision} · {new Date(item.updatedAt).toLocaleString("zh-CN")}</small></button><div>{lifecycle === "active" ? <button type="button" disabled={busy || dirty || loading} onClick={() => void change(item, "archived")}>归档</button> : <button type="button" disabled={busy || dirty || loading} onClick={() => void change(item, "active")}>恢复</button>}{lifecycle !== "deleted" ? <button type="button" disabled={busy || dirty || loading} onClick={() => void change(item, "deleted")}>删除</button> : <small>可恢复 · 不影响已有卡片</small>}</div></li>)}</ul>
    {cursor ? <button type="button" disabled={loading} onClick={() => void load(true)}>加载更多会话</button> : null}
  </section>;
}
