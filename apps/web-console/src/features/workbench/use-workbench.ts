import { useEffect, useRef, useState } from "react";
import type { AgentBuilderCatalog, AgentSpaceRunSelection, WorkbenchMessageInput, WorkbenchSession, WorkbenchAttachment } from "@orbit/runtime-contracts";
import { agentBuilderApi } from "../../api/agent-builder";
import { workbenchApi as api } from "../../api/workbench";
import { getErrorMessage } from "../../lib/errors/error-factory";
import { useWorkbenchSession } from "./use-workbench-session";

function remembered() { try { return sessionStorage.getItem("orbit:workbench-session") ?? undefined; } catch { return undefined; } }
/** 首页主助手输入、历史与异步执行恢复；与普通业务聊天状态和 ID 完全分离。 */
export function useWorkbench(onResourcesChanged: () => void | Promise<void>, workspaceId?: string) {
  const [id, setId] = useState<string | undefined>(remembered);
  const state = useWorkbenchSession(id);
  const [sessions, setSessions] = useState<WorkbenchSession[]>([]);
  const [nextCursor, setNextCursor] = useState<string>();
  const [catalog, setCatalog] = useState<AgentBuilderCatalog>({ models: [], skills: [] });
  const modelId = state.session?.modelId || catalog.defaultModel || catalog.models[0]?.reference;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [posting, setPosting] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState("");
  const [designDirty, setDesignDirty] = useState(false);
  const [notice, setNotice] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const locked = useRef(false), mounted = useRef(true), generation = useRef(0);
  const current = useRef(state); current.current = state;
  const retryable = useRef<{ sessionId: string; input: WorkbenchMessageInput }>();
  const pending = useRef<{ sessionId: string; input: WorkbenchMessageInput }>();
  const notified = useRef("");
  const running = state.session?.turns.at(-1)?.status === "running";
  const busy = posting || uncertain || running;
  const key = id ?? `new:${workspaceId ?? ""}`;
  const draft = drafts[key] ?? "";
  function remember(next?: string) { try { if (next) sessionStorage.setItem("orbit:workbench-session", next); else sessionStorage.removeItem("orbit:workbench-session"); } catch { /* 历史仍可从服务端选择。 */ } }
  function setDraft(value: string | ((current: string) => string)) { setDrafts(previous => ({ ...previous, [key]: typeof value === "function" ? value(previous[key] ?? "") : value })); }
  /** 上传完成后按附件实际归属追加引用，保留用户正在编辑的输入。 */
  function attachToDraft(item: WorkbenchAttachment) {
    setDrafts(previous => ({ ...previous, [item.sessionId]: `${previous[item.sessionId] ? previous[item.sessionId] + "\n" : ""}请查看本会话附件 ${item.id}（${item.name}）的校验摘要。经我确认后再导入和安装，不自动修改Agent。` }));
  }
  async function refreshSessions(more = false) {
    const page = await api.list({ limit: 50, ...(more && nextCursor ? { cursor: nextCursor } : {}) });
    if (!mounted.current) return;
    setSessions(previous => more ? [...new Map([...previous, ...page.items].map(item => [item.id, item])).values()] : page.items); setNextCursor(page.nextCursor);
  }
  const catalogRequest = useRef(0);
  async function loadCatalog() {
    const request = ++catalogRequest.current;
    try {
      const available = await agentBuilderApi.catalog();
      if (mounted.current && request === catalogRequest.current) { setCatalog(available); setError(""); }
    } catch (cause) { if (mounted.current && request === catalogRequest.current) setError(getErrorMessage(cause)); }
  }
  useEffect(() => {
    mounted.current = true;
    void loadCatalog(); void refreshSessions().catch(cause => { if (mounted.current) setError(getErrorMessage(cause)); });
    return () => { mounted.current = false; generation.current++; };
  }, []);
  function select(next?: string) {
    if (locked.current || uncertain || running || designDirty) { if (designDirty) setError("请先保存或撤销方案的手工修改，再切换会话。"); return; }
    generation.current++; setId(next); remember(next); setError(""); setNotice("");
    if (next === id) void state.select(next);
  }
  async function reconcile() {
    const request = pending.current;
    if (!request) { await current.current.reload(); return; }
    try {
      const turn = await api.turn(request.sessionId, request.input.turnId);
      if (!mounted.current || pending.current !== request) return;
      pending.current = undefined; retryable.current = undefined; setUncertain(false);
      setDrafts(previous => ({ ...previous, [request.sessionId]: previous[request.sessionId]?.trim() === request.input.message ? "" : previous[request.sessionId] ?? "" }));
      setNotice(turn.status === "running" ? "已恢复本轮，继续读取执行状态。" : "已找到本轮记录，没有重新执行。");
      await current.current.reload();
    } catch (cause) {
      if (!mounted.current || pending.current !== request) return;
      const context = cause && typeof cause === "object" && "context" in cause ? cause.context : cause;
      if (context && typeof context === "object" && "status" in context && context.status === 404) { retryable.current = request; pending.current = undefined; setUncertain(false); }
      setError(getErrorMessage(cause));
    }
  }
  /** 附件先绑定真实主会话，创建不调用模型；并发上传/提交共用会话锁。 */
  async function ensureSession() {
    if (busy || locked.current || designDirty) throw new Error("请等待当前操作完成并保存方案。");
    if (state.loading || id && state.session?.id !== id) throw new Error("会话仍在读取，请稍后再添加附件。");
    if (id && state.session?.id === id) return id;
    if (!modelId) throw new Error("请先在「模型配置」中添加模型，再上传附件。");
    locked.current = true; setPosting(true);
    try {
      const created = await state.create({ modelId, title: "Skill 附件", workspaceId });
      if (!created) throw new Error("无法创建附件所属会话。");
      setId(created.id); remember(created.id);
      setDrafts(previous => ({ ...previous, [created.id]: previous[key] ?? "", [key]: "" }));
      setSessions(previous => [created, ...previous.filter(item => item.id !== created.id)]);
      return created.id;
    } finally { locked.current = false; if (mounted.current) setPosting(false); }
  }
  async function send(message = draft, spaceRun?: AgentSpaceRunSelection, onCreated?: (sessionId: string) => void) {
    if (!message.trim() || designDirty || busy || locked.current || (id && state.session?.id !== id) || state.loading || state.session?.lifecycle !== undefined && state.session.lifecycle !== "active") return false;
    if (!modelId) { setError("请先在「模型配置」中添加可用模型。"); return false; }
    locked.current = true; setPosting(true); setError(""); setNotice("");
    const epoch = generation.current;
    let target = state.session;
    try {
      if (!target) {
        target = await state.create({ modelId, title: message.trim().slice(0, 60), workspaceId });
        if (!target || !mounted.current || epoch !== generation.current) return false;
        setId(target.id); remember(target.id);
        const created = target;
        onCreated?.(created.id);
        setSessions(previous => [created, ...previous.filter(item => item.id !== created.id)]);
        setDrafts(previous => ({ ...previous, [key]: "", [created.id]: message }));
      }
      const previousRequest = retryable.current;
      const input = previousRequest?.sessionId === target.id && previousRequest.input.message === message.trim() && JSON.stringify(previousRequest.input.spaceRun) === JSON.stringify(spaceRun) ? previousRequest.input : { turnId: crypto.randomUUID(), revision: target.revision, message: message.trim(), ...(spaceRun && { spaceRun }) };
      const request = { sessionId: target.id, input }; pending.current = request;
      await api.send(target.id, input);
      if (!mounted.current || epoch !== generation.current) return false;
      pending.current = undefined; retryable.current = undefined;
      setDrafts(previous => ({ ...previous, [target!.id]: previous[target!.id]?.trim() === input.message ? "" : previous[target!.id] ?? "" }));
      await current.current.reload(); return true;
    } catch (cause) {
      if (mounted.current && epoch === generation.current) { setError(getErrorMessage(cause)); if (pending.current) { setUncertain(true); await reconcile(); } }
      return false;
    } finally { locked.current = false; if (mounted.current) setPosting(false); }
  }
  // 只轮询读取，不重发消息。模型目录失败不会阻断已存在回合的恢复或停止。
  useEffect(() => {
    if (!running && !uncertain) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { if (uncertain) await reconcile(); else await current.current.reload(); }
      finally { if (!cancelled) timer = setTimeout(() => void poll(), 700); }
    };
    timer = setTimeout(() => void poll(), 700);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [running, uncertain, state.session?.id]);
  useEffect(() => {
    const session = state.session;
    if (!session) return;
    const marker = `${session.id}:${session.resources.map(resource => `${resource.type}:${resource.id}:${resource.revision ?? ""}:${resource.versionId ?? ""}`).join(",")}:${session.operations.filter(operation => operation.status === "succeeded" && operation.resources.length).map(operation => operation.id).join(",")}`;
    if (marker !== notified.current) { notified.current = marker; if (session.resources.length) void Promise.resolve(onResourcesChanged()).catch(cause => setError(getErrorMessage(cause))); }
    // 更新当前会话的目录摘要，保留用户已经翻到的历史页。
    setSessions(previous => {
      const entry = previous.find(item => item.id === session.id);
      if (entry && entry.revision >= session.revision) return previous;
      const { turns, tasks, operations, resources, history, lastSequence, ...summary } = session;
      const next = previous.filter(item => item.id !== summary.id);
      if (summary.lifecycle === "active") next.push(summary);
      return next.sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
    });
  }, [state.session?.id, state.session?.lastSequence]);
  async function move(sessionId: string, nextWorkspaceId: string | null) {
    const session = await api.get(sessionId);
    const moved = await api.move(session, nextWorkspaceId);
    setSessions(previous => previous.map(item => item.id === sessionId ? moved : item));
    if (id === sessionId) await state.reload();
  }
  async function remove(sessionId: string) {
    await api.lifecycle(await api.get(sessionId), "deleted");
    setSessions(previous => previous.filter(item => item.id !== sessionId));
    if (id === sessionId) select();
  }
  function reset() {
    if (busy || designDirty || locked.current) return;
    select();
  }
  async function stop() { await state.stop(); await reconcile(); }
  async function refresh() { await Promise.all([loadCatalog(), refreshSessions(), id && !state.session ? state.select(id) : reconcile()]); }
  return { ...state, session: state.session?.id === id ? state.session : undefined, id, sessions, nextCursor, refreshSessions, modelId, draft, setDraft, attachToDraft,
    posting, uncertain, busy, designDirty, setDesignDirty, error: error || state.error, notice, textareaRef, ensureSession, send, stop, refresh, refreshCatalog: loadCatalog, select, move, remove, reset, switchingLocked: busy || designDirty };
}
