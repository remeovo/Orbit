import { fetchAgents } from "../../api/agents";
import { readAgentBuilderPrompt } from "@orbit/runtime-contracts";
import { useEffect, useRef, useState } from "react";
import { agentBuilderApi as api, type AgentBuilderCatalog, type AgentBuilderPlan, type AgentBuilderSession, type BuilderSessionSummary } from "../../api/agent-builder";
import type { AgentBuilderOperation } from "@orbit/runtime-contracts";
import { getErrorMessage } from "../../lib/errors/error-factory";

/** 一次窗口只执行一个写操作，服务器历史是恢复依据。 */
export function useAgentBuilder(agentId?: string, onApplied?: () => void | Promise<void>) {
  const [baseline, setBaseline] = useState<AgentBuilderPlan | null>(null);
  const [sessions, setSessions] = useState<BuilderSessionSummary[]>([]);
  const [session, setSession] = useState<AgentBuilderSession | null>(null);
  const [catalog, setCatalog] = useState<AgentBuilderCatalog>({ models: [], skills: [] });
  const [plan, setPlan] = useState<AgentBuilderPlan | null>(null);
  const [modelId, setModelId] = useState("");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reply, setReply] = useState("");
  const [pendingMessage, setPendingMessage] = useState("");
  const [operations, setOperations] = useState<AgentBuilderOperation[]>([]);
  const controller = useRef<AbortController | null>(null);
  const locked = useRef(false);
  const mounted = useRef(true);
  const adopt = (next: AgentBuilderSession) => { setSession(next); setPlan(next.plan); setOperations(next.operations); setModelId(next.modelId); };
  const dirty = Boolean(session && plan && JSON.stringify(plan) !== JSON.stringify(session.plan));
  async function refresh() { const history = await api.list();if (mounted.current) setSessions(history); }
  useEffect(() => {
    mounted.current = true;
    void Promise.all([api.catalog(), api.list(), agentId ? fetchAgents() : Promise.resolve([])]).then(([available, history, agents]) => {
      if (!mounted.current) return;
      setCatalog(available);setSessions(history);
      if (agentId) {
        const agent = agents.find(item => item.id === agentId);
        if (!agent) throw new Error("当前 Agent 已不存在，请刷新列表。");
        setBaseline({ name: agent.name, description: agent.description, ...readAgentBuilderPrompt(agent.systemPrompt), modelId: agent.configuration?.modelId ?? "", skillIds: agent.skills.map(skill => skill.skillId) });
      }
    }).catch(cause => { if (mounted.current) setError(getErrorMessage(cause)); })
      .finally(() => { if (mounted.current) setLoading(false); });
    return () => { mounted.current = false; controller.current?.abort(); };
  }, []);
  async function action(work: () => Promise<void>) {
    if (locked.current) return false;
    locked.current = true;setBusy(true);setError("");
    try { await work();return true; }
    catch (cause) { if (mounted.current) setError(getErrorMessage(cause));return false; }
    finally { locked.current = false;if (mounted.current) setBusy(false); }
  }
  async function start() {
    await action(async () => {
      if (!modelId) return;
      const created = await api.create(modelId, agentId);
      if (!mounted.current) return;
      adopt(created);setReply("");setPendingMessage("");await refresh();
    });
  }
  async function select(id: string) {
    if (dirty) { setError("请先保存右侧方案，再切换会话。");return; }
    await action(async () => { const next = await api.get(id);if (mounted.current) { adopt(next);setReply("");setPendingMessage(""); } });
  }
  async function reload() {
    await action(async () => {
      const [available, history] = await Promise.all([api.catalog(), api.list()]);
      if (!mounted.current) return;
      setCatalog(available);setSessions(history);
      if (session) { adopt(await api.get(session.id));setReply("");setPendingMessage(""); }
    });
  }
  async function savePlan() {
    return action(async () => { if (session && plan) { adopt(await api.plan(session, plan));await refresh(); } });
  }
  async function send() {
    if (!modelId || !input.trim() || dirty || loading) return;
    await action(async () => {
      const request = new AbortController();controller.current = request;
      const message = input.trim();setReply("");setOperations([]);setPendingMessage(message);
      let completed = false;
      try {
        const current = session ?? await api.create(modelId, agentId);
        if (request.signal.aborted || !mounted.current) return;
        if (!session) adopt(current);
        await api.turn(current, modelId, message, crypto.randomUUID(), request.signal, event => {
          if (!mounted.current) return;
          if (event.type === "text") setReply(text => text + event.delta);
          if (event.type === "operation") setOperations(list => [...list, event.operation]);
          if (event.type === "error") setError(event.message);
          if (event.type === "session") { completed = true;adopt(event.session);setInput("");setReply("");setPendingMessage(""); }
        });
        if (!completed) { setReply("");setPendingMessage(""); }
      } catch (cause) {
        if (mounted.current) {
          setReply("");setPendingMessage("");
          setError(request.signal.aborted ? "已停止。本轮未完成的回复与方案未保存，输入仍保留；如停止时已完成，可重新加载会话查看。" : getErrorMessage(cause));
        }
      } finally { controller.current = null;await refresh(); }
    });
  }
  async function apply() {
    await action(async () => {
      if (!session || !plan) return;
      const savedPlan = dirty ? await api.plan(session, plan) : session;
      adopt(savedPlan);
      const applied = await api.apply(savedPlan);adopt(applied);await refresh();await onApplied?.();
    });
  }
  function reset() { if (dirty) { setError("请先保存右侧方案，再开始新设计。");return; }setSession(null);setPlan(null);setReply("");setPendingMessage("");setInput("");setOperations([]);setError(""); }
  return { baseline, sessions, session, catalog, plan, setPlan, modelId, setModelId, input, setInput, busy, loading, error, reply, pendingMessage, operations, dirty, discard: () => { if (!locked.current && session) { setPlan(session.plan);setError(""); } }, start, select, reload, savePlan, send, apply, reset, stop: () => controller.current?.abort() };
}
