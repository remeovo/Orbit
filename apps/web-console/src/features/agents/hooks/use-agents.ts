import { stableSerialize } from "@orbit/workflow-core";
import { getErrorMessage } from "../../../lib/errors/error-factory";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  createAgentProfile,
  deleteAgentProfile,
  fetchAgents,
  updateAgentProfile,
  resolveAgentSkills,
  defaultAgentProfileInput,
  type AgentProfile,
  type AgentProfileInput,
  type AgentRuntimeContext,
  type AgentSkillPreflightResult,
} from "../../../api/index";
import { agentDraftFromProfile } from "../lib/agent-profile";

/** 管理 Agent 草稿、保存和绑定技能检查。 */
export function useAgents() {
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);
  const [agentDraft, setAgentDraft] = useState<AgentProfileInput>(
    defaultAgentProfileInput,
  );
  const [isNewAgentDraft, setIsNewAgentDraft] = useState(false);
  const [agentSaving, setAgentSaving] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [agentSkillPreflight, setAgentSkillPreflight] =
    useState<AgentSkillPreflightResult | null>(null);
  const [agentSkillPreflightLoading, setAgentSkillPreflightLoading] =
    useState(false);
  // 每张卡片保留未保存编辑，导航和列表刷新不丢弃用户输入。
  const drafts = useRef(new Map<string, AgentProfileInput>());
  const interaction = useRef(0);
  const refreshRequest = useRef(0);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!drafts.current.size) return;
      event.preventDefault();event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  const activeAgent = useMemo(
    () => agents.find((agent) => agent.id === activeAgentId) ?? null,
    [agents, activeAgentId],
  );

  function runtimeContextFromDraft(): AgentRuntimeContext {
    return {
      id: activeAgent?.id ?? "draft-agent",
      name: agentDraft.name,
      skills: agentDraft.skills,
    };
  }

  async function refreshAgents(selectFirst = false, signal?: AbortSignal): Promise<AgentProfile[]> {
    const request = ++refreshRequest.current;
    const startedAt = interaction.current;
    const nextAgents = await fetchAgents(signal);
    signal?.throwIfAborted();
    // 旧列表也可能尚不包含新卡片；期间有选择或编辑时，丢弃整个旧快照。
    if (request !== refreshRequest.current || startedAt !== interaction.current) return nextAgents;
    setAgents(nextAgents);
    if (isNewAgentDraft) return nextAgents;
    const nextActiveAgent =
      nextAgents.find((agent) => agent.id === activeAgentId) ??
      (selectFirst ? (nextAgents[0] ?? null) : null);
    if (nextActiveAgent) {
      setActiveAgentId(nextActiveAgent.id);
      setAgentDraft(drafts.current.get(nextActiveAgent.id) ?? agentDraftFromProfile(nextActiveAgent));
      setIsNewAgentDraft(false);
    } else if (nextAgents.length === 0) {
      setActiveAgentId(null);
      setAgentDraft(defaultAgentProfileInput);
      setIsNewAgentDraft(false);
    }
    return nextAgents;
  }

  async function refreshAgentsSafely(selectFirst = false): Promise<void> {
    const startedAt = interaction.current;
    const request = refreshRequest.current + 1;
    try {
      await refreshAgents(selectFirst);
      if (startedAt === interaction.current && request === refreshRequest.current) setAgentError(null);
    } catch (err) {
      if (startedAt === interaction.current && request === refreshRequest.current) setAgentError(getErrorMessage(err));
    }
  }


  function selectAgent(agent: AgentProfile): void {
    interaction.current++;
    setAgentError(null);
    setActiveAgentId(agent.id);
    setAgentDraft(drafts.current.get(agent.id) ?? agentDraftFromProfile(agent));
    setAgentSkillPreflight(null);
    setIsNewAgentDraft(false);
  }

  function handleCreateAgent(): void {
    interaction.current++;
    setActiveAgentId(null);
    setAgentDraft(drafts.current.get("new") ?? { ...defaultAgentProfileInput });
    setAgentSkillPreflight(null);
    setIsNewAgentDraft(true);
    setAgentError(null);
  }

  function handleAgentDraftChange(nextDraft: AgentProfileInput): void {
    interaction.current++;
    const key = isNewAgentDraft ? "new" : activeAgentId ?? "new";
    const baseline = activeAgent ? agentDraftFromProfile(activeAgent) : defaultAgentProfileInput;
    if (stableSerialize(nextDraft) === stableSerialize(baseline)) drafts.current.delete(key);
    else drafts.current.set(key, nextDraft);
    setAgentDraft(nextDraft);
    setAgentSkillPreflight(null);
  }

  async function handleResolveAgentSkills(): Promise<void> {
    setAgentSkillPreflightLoading(true);
    try {
      setAgentSkillPreflight(
        await resolveAgentSkills(runtimeContextFromDraft()),
      );
      setAgentError(null);
    } catch (err) {
      setAgentError(getErrorMessage(err));
    } finally {
      setAgentSkillPreflightLoading(false);
    }
  }

  async function handleSaveAgent() {
    if (!activeAgent && !isNewAgentDraft) {
      return null;
    }
    if (!agentDraft.name.trim() || !agentDraft.systemPrompt.trim()) {
      setAgentError("请填写 Agent 名称和职责。");
      return null;
    }
    setAgentSaving(true);
    try {
      const draftToSave = agentDraft;
      const agent = activeAgent
        ? await updateAgentProfile(activeAgent.id, draftToSave)
        : await createAgentProfile(draftToSave);
      drafts.current.delete(activeAgent?.id ?? "new");
      setAgents((current) =>
        activeAgent
          ? current.map((item) => (item.id === agent.id ? agent : item))
          : [agent, ...current],
      );
      setActiveAgentId(agent.id);
      setAgentDraft(agentDraftFromProfile(agent));
      setAgentSkillPreflight(null);
      setIsNewAgentDraft(false);
        setAgentError(null);
      return agent;
    } catch (err) {
      setAgentError(getErrorMessage(err));
      return null;
    } finally {
      setAgentSaving(false);
    }
  }

  async function handleDeleteAgent(agent: AgentProfile): Promise<boolean> {
    setAgentSaving(true);
    try {
      await deleteAgentProfile(agent.id);
      drafts.current.delete(agent.id);
      const nextAgents = agents.filter((item) => item.id !== agent.id);
      setAgents(nextAgents);
      const nextAgent = nextAgents[0] ?? null;
      setActiveAgentId(nextAgent?.id ?? null);
      setAgentDraft(
        nextAgent ? agentDraftFromProfile(nextAgent) : defaultAgentProfileInput,
      );
      setAgentSkillPreflight(null);
      setIsNewAgentDraft(false);
      setAgentError(null);
      return true;
    } catch (err) {
      setAgentError(getErrorMessage(err));
      return false;
    } finally {
      setAgentSaving(false);
    }
  }

  function discardAgentDraft(): void {
    interaction.current++;
    drafts.current.delete(isNewAgentDraft ? "new" : activeAgentId ?? "new");
    setAgentDraft(activeAgent ? agentDraftFromProfile(activeAgent) : defaultAgentProfileInput);
    setAgentSkillPreflight(null);
    setAgentError(null);
  }

  return {
    agents,
    activeAgent,
    activeAgentId,
    agentDraft,
    isNewAgentDraft,
    agentSaving,
    agentError,
    agentSkillPreflight,
    agentSkillPreflightLoading,
    refreshAgentsSafely,
    refreshAgents,
    selectAgent,
    handleCreateAgent,
    handleAgentDraftChange,
    handleResolveAgentSkills,
    handleSaveAgent,
    handleDeleteAgent,
    discardAgentDraft,
  };
}
