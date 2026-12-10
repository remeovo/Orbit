import { useEffect, useRef, useState } from "react";
import { builderModelBlockedReason, builderUndoTarget, mergeBuilderPlans, type BuilderMergeChoices, sameBuilderProfile, type BuilderProfile, readAgentBuilderPrompt, type AgentBuilderOperation, type AgentBuilderTurn } from "@orbit/runtime-contracts";
import { agentBuilderApi as api, type AgentBuilderCatalog, type AgentBuilderPlan, type AgentBuilderSession, type BuilderSessionSummary } from "../../api/agent-builder";
import { fetchAgents } from "../../api/agents";
import { getErrorMessage } from "../../lib/errors/error-factory";

/** 会话恢复仅在浏览器保存标识，不复制历史、配置正文或密钥。 */
function remember(key: string, id?: string) {
  try { if (id) sessionStorage.setItem(key, id); else sessionStorage.removeItem(key); }
  catch { /* 禁用浏览器存储时仍可从服务端历史选择会话。 */ }
}

/** 服务端 Session / Turn 是权威状态，断线先查询，不自动重发模型请求。 */
export function useAgentBuilder(agentId?: string, onApplied?: () => void | Promise<void>, mode: "agent" | "workflow" = "agent", designSessionId?: string) {
  const [availableProfile, setAvailableProfile] = useState<BuilderProfile | null>(null);
  const [profileError, setProfileError] = useState("");
  const [conflict, setConflict] = useState<AgentBuilderSession | null>(null);
  const [baseline, setBaseline] = useState<AgentBuilderPlan | null>(null);
  const [sessions, setSessions] = useState<BuilderSessionSummary[]>([]);
  const [session, setSession] = useState<AgentBuilderSession | null>(null);
  const [catalog, setCatalog] = useState<AgentBuilderCatalog>({ models: [], skills: [] });
  const [plan, setPlan] = useState<AgentBuilderPlan | null>(null);
  const [turn, setTurn] = useState<AgentBuilderTurn | null>(null);
  const [modelId, setModelId] = useState("");
  const [input, setInput] = useState("");
  const [working, setWorking] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [reply, setReply] = useState("");
  const [pendingMessage, setPendingMessage] = useState("");
  const [operations, setOperations] = useState<AgentBuilderOperation[]>([]);
  const mounted = useRef(false);
  const locked = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const current = useRef<AgentBuilderSession | null>(null);
  const awaiting = useRef<string | null>(null);
  const poll = useRef<ReturnType<typeof setTimeout>>();
  const reads = useRef(0);
  const generation = useRef(0);
  const storageKey = designSessionId ? `orbit:builder-task:${designSessionId}` : `orbit:builder-session:${mode === "workflow" ? "workflow" : agentId ?? "new"}`;
  const dirty = Boolean(session && plan && JSON.stringify(plan) !== JSON.stringify(session.plan));
  const selectedModel = catalog.models.find(model => model.reference === modelId);
  const modelBlockedReason = modelId && !selectedModel ? "当前规划模型不在目录中，请刷新并选择可用修订。" : builderModelBlockedReason(selectedModel?.capabilities);
  const busy = working || recovering || turn?.status === "running";
  const readOnly = Boolean(session?.lifecycle && session.lifecycle !== "active");
  const [loadingHistory, setLoadingHistory] = useState(false);

  const needsProfileReview = Boolean(session && (session.profile
    ? availableProfile && !sameBuilderProfile(session.profile, availableProfile)
    : session.messages.length || turn?.error?.code === "BUILDER_PROFILE_CHANGED"));
  async function loadProfile() {
    try { const profile = await api.profile(); if (mounted.current) { setAvailableProfile(profile); setProfileError(""); } }
    catch { if (mounted.current) setProfileError("无法读取助手版本，请刷新重试；已有方案和历史仍保留。"); }
  }
  function schedule(id: string, token: number) {
    clearTimeout(poll.current);
    poll.current = setTimeout(() => { void sync(id, token); }, 1000);
  }
  function adopt(next: AgentBuilderSession, token = generation.current) {
    if (!mounted.current || token !== generation.current) return;
    reads.current++;
    current.current = next;
    setConflict(null); setSession(next); setPlan(next.plan); setOperations(next.turns?.at(-1)?.operations ?? next.operations); setModelId(next.modelId);
    const latest = next.turns?.at(-1) ?? null;
    setTurn(latest); setRecovering(false); remember(storageKey, next.id);
    if (latest?.status === "running") { awaiting.current = latest.id; schedule(next.id, token); }
    else { clearTimeout(poll.current); setReply(""); setPendingMessage(""); }
  }
  async function sync(id: string, token = generation.current) {
    const read = ++reads.current;
    try {
      const next = await api.get(id);
      if (!mounted.current || token !== generation.current || read !== reads.current || current.current?.id !== id) return;
      adopt(next, token);
      const latest = next.turns?.at(-1);
      if (latest && latest.status !== "running" && (!awaiting.current || latest.id === awaiting.current)) {
        setError(latest.error?.message ?? "");
        if (latest.id === awaiting.current && latest.status === "succeeded") setInput("");
        awaiting.current = null;
      } else if (latest?.status !== "running") awaiting.current = null;
    } catch (cause) {
      if (!mounted.current || token !== generation.current || read !== reads.current || current.current?.id !== id) return;
      // 未能确认终态时阻止第二次发送，避免把网络故障当作可安全重试。
      setRecovering(true); setError(`无法确认本轮状态：${getErrorMessage(cause)}。请刷新状态后再发送。`);
      schedule(id, token);
    }
  }
  async function refresh() {
    const history = await api.list();
    if (mounted.current) setSessions(history);
  }
  useEffect(() => {
    mounted.current = true;
    const token = ++generation.current;
    void loadProfile();
    void Promise.allSettled([api.catalog(), api.list(), agentId ? fetchAgents() : Promise.resolve([])]).then(async ([available, history, agents]) => {
      if (!mounted.current || token !== generation.current) return;
      const failures = [available, history, agents].flatMap(result => result.status === "rejected" ? [getErrorMessage(result.reason)] : []);
      setLoadError(failures.join("；"));
      if (available.status === "fulfilled") setCatalog(available.value);
      if (history.status === "fulfilled") setSessions(history.value);
      if (agentId && agents.status === "fulfilled") {
        const agent = agents.value.find(item => item.id === agentId);
        if (agent) setBaseline({ name: agent.name, description: agent.description, ...readAgentBuilderPrompt(agent.systemPrompt), modelId: agent.configuration?.modelId ?? "", skillIds: agent.skills.map(skill => skill.skillId) });
        else setLoadError("当前 Agent 已不存在，请刷新列表。");
      }
      let remembered: string | null = null;
      try { remembered = designSessionId ?? sessionStorage.getItem(storageKey); } catch { /* 可改为手动选择历史。 */ }
      // 模型目录故障不能阻断 Session 恢复与停止。
      if (remembered) {
        try { adopt(await api.get(remembered), token); }
        catch { remember(storageKey); setError("上次会话暂不可用，可从历史会话恢复或刷新重试。"); }
      }
    }).catch(cause => { if (mounted.current && token === generation.current) setError(getErrorMessage(cause)); })
      .finally(() => { if (mounted.current && token === generation.current) setLoading(false); });
    return () => { mounted.current = false; generation.current++; clearTimeout(poll.current); controller.current?.abort(); };
  }, [agentId, mode, designSessionId]);

  async function action(work: () => Promise<void>, navigation = false) {
    if (locked.current || busy || loading || (readOnly && !navigation)) return false;
    locked.current = true; setWorking(true); setError("");
    try { await work(); return true; }
    catch (cause) {
      if (mounted.current) {
        setError(getErrorMessage(cause));
        const record = cause && typeof cause === "object" ? cause : {};
        const context = "context" in record && record.context && typeof record.context === "object" ? record.context : record;
        if ("code" in context && context.code === "BUILDER_CONFLICT" && current.current) {
          // 只读取远端，不覆盖本地草稿；卡片冲突（Session 未变）仍走原错误提示。
          try { const latest = await api.get(current.current.id); if (mounted.current && latest.id === current.current?.id && latest.revision !== current.current.revision) setConflict(latest); }
          catch { if (mounted.current) setError("检测到并发修改，但暂时无法读取最新方案。本地输入仍保留，请重试检查冲突。"); }
        }
      }
      return false;
    }
    finally { locked.current = false; if (mounted.current) setWorking(false); }
  }
  async function select(id: string) {
    if (dirty) { setError("请先保存或撤销手动修改，再切换会话。"); return; }
    await action(async () => {
      const token = ++generation.current;
      const next = await api.get(id);
      if ((next.mode ?? "agent") !== mode) throw new Error("请选择当前设计类型的历史会话。");
      adopt(next, token); setInput(""); setReply(""); setPendingMessage("");
    }, true);
  }
  async function reload() {
    if (dirty || conflict) { setError("请先处理本地修改与冲突，再刷新状态。"); return; }
    await loadProfile();
    const [available, history] = await Promise.allSettled([api.catalog(), api.list()]);
    if (!mounted.current) return;
    if (available.status === "fulfilled") setCatalog(available.value);
    if (history.status === "fulfilled") setSessions(history.value);
    const failures = [available, history].flatMap(result => result.status === "rejected" ? [getErrorMessage(result.reason)] : []);
    setLoadError(failures.join("；"));
    if (current.current) await sync(current.current.id);
    else setError("");
  }
  async function savePlan() {
    if (conflict) return false;
    return action(async () => { if (current.current && plan) { adopt(await api.plan(current.current, plan)); await refresh(); } });
  }
  async function acceptProfile() {
    if (conflict || dirty || !availableProfile) return;
    await action(async () => {
      if (!current.current) return;
      try { adopt(await api.adoptProfile(current.current, availableProfile.fingerprint)); await refresh(); }
      finally { await loadProfile(); }
    });
  }
  async function send() {
    if (!modelId || !input.trim() || dirty || conflict || modelBlockedReason || needsProfileReview) return;
    await action(async () => {
      const request = new AbortController(); controller.current = request;
      const message = input.trim(); const token = generation.current;
      setReply(""); setOperations([]); setPendingMessage(message);
      let id: string | undefined;
      let complete = false;
      try {
        const next = current.current ?? await api.create(modelId, agentId, mode === "workflow" ? mode : undefined);
        id = next.id;
        if (request.signal.aborted || !mounted.current) return;
        adopt(next, token);
        // 恢复会话会带回上一轮记录；本次请求只展示本轮候选和统计。
        setOperations([]); setTurn(null); setPendingMessage(message);
        // 本地已知待执行意图但服务端尚未返回 turn 时，仍保持单写锁。
        const turnId = crypto.randomUUID(); awaiting.current = turnId;
        await api.turn(next, modelId, message, turnId, request.signal, event => {
          if (!mounted.current || token !== generation.current) return;
          if (event.type === "turn") { setTurn(event.turn); if (event.turn.status === "running") clearTimeout(poll.current); }
          if (event.type === "progress") setTurn(previous => previous?.id === turnId ? { ...previous, progress: event.progress } : previous);
          if (event.type === "profile") { setAvailableProfile(event.profile); setProfileError(""); }
          if (event.type === "text") setReply(text => text + event.delta);
          if (event.type === "operation") setOperations(items => [...items, event.operation]);
          if (event.type === "error") setError(event.message);
          if (event.type === "session") { complete = true; adopt(event.session, token); setInput(""); awaiting.current = null; }
        });
      } catch (cause) {
        if (mounted.current) setError(getErrorMessage(cause));
      } finally {
        controller.current = null;
        if (!complete && id && mounted.current && token === generation.current) {
          setReply(""); setPendingMessage("");
          await sync(id, token);
        }
        if (mounted.current) await refresh();
      }
    });
  }
  async function stop() {
    const active = current.current;
    if (!active) { controller.current?.abort(); return; }
    try {
      const latest = await api.get(active.id);
      const running = latest.turns?.find(item => item.status === "running");
      if (running) await api.cancel(active.id, running.id);
      controller.current?.abort();
      await sync(active.id);
    } catch (cause) { if (mounted.current) setError(`停止尚未确认：${getErrorMessage(cause)}。请刷新状态重试。`); }
  }
  async function apply() {
    if (conflict) return;
    await action(async () => {
      if (!current.current || !plan) return;
      const saved = dirty ? await api.plan(current.current, plan) : current.current;
      adopt(saved); adopt(await api.apply(saved)); await refresh(); await onApplied?.();
    });
  }
  async function checkConflict() {
    await action(async () => {
      if (!current.current) return;
      const latest = await api.get(current.current.id);
      if (latest.revision === current.current.revision) { setConflict(null); return; }
      setConflict(latest);
    });
  }
  function resolveConflict(choices: BuilderMergeChoices, useLatest = false) {
    if (!session || !plan || !conflict || busy || locked.current) return;
    if (conflict.turns?.some(turn => turn.status === "running")) { setError("远端回合仍在执行，请等待完成后重新检查冲突。"); return; }
    const merged = mergeBuilderPlans(session.plan, plan, conflict.plan, choices);
    if (!useLatest && merged.conflicts.length) { setError("请先选择每个冲突字段保留哪一侧。"); return; }
    const next = conflict;
    adopt(next); setPlan(useLatest ? next.plan : merged.plan); setError("");
    // 仅更新本地编辑基线；用户检查差异后另行保存，不自动调用模型或应用卡片。
  }
  async function undoPlan(changeId: string) {
    if (dirty || conflict) return;
    await action(async () => {
      if (!current.current || builderUndoTarget(current.current.planChanges)?.id !== changeId) return;
      adopt(await api.undo(current.current, changeId)); await refresh();
    });
  }
  function reset() {
    if (locked.current || busy) return;
    if (dirty) { setError("请先保存或撤销手动修改，再开始新设计。"); return; }
    generation.current++; awaiting.current = null; clearTimeout(poll.current); remember(storageKey); current.current = null;
    setConflict(null); setSession(null); setPlan(null); setTurn(null); setReply(""); setPendingMessage(""); setInput(""); setOperations([]); setError("");
  }
  async function loadOlder() {
    const active = current.current, beforeId = active?.historyWindow?.nextBeforeId;
    if (!active || !beforeId || loadingHistory) return;
    const token = generation.current; setLoadingHistory(true);
    try {
      const page = await api.history(active.id, beforeId);
      if (!mounted.current || token !== generation.current || current.current?.id !== active.id) return;
      const next = { ...current.current, messages: [...page.messages, ...current.current.messages].filter((message, index, all) => all.findIndex(item => item.id === message.id) === index), historyWindow: { totalMessages: page.totalMessages, nextBeforeId: page.nextBeforeId } };
      current.current = next; setSession(next);
    } catch (cause) { if (mounted.current) setError(getErrorMessage(cause)); }
    finally { if (mounted.current) setLoadingHistory(false); }
  }
  function forget(id: string) { if (current.current?.id === id && !busy && !dirty) reset(); }
  return { mode, readOnly, loadingHistory, loadOlder, forget, modelBlockedReason, conflict, checkConflict, resolveConflict, undoPlan, availableProfile, profileError, needsProfileReview, acceptProfile, baseline, sessions, session, catalog, plan, setPlan, modelId, setModelId, input, setInput, turn, busy, recovering, loading, error: loadError || error, reply, pendingMessage, operations, dirty,
    discard: () => { if (!locked.current && !busy && !conflict && session) { setPlan(session.plan); setError(""); } },
    select, reload, savePlan, send, apply, reset, stop };
}
