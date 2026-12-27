import type { EvaluationSeed } from "../features/evaluations/EvaluationForm";
import type { WorkbenchSearchHit } from "@orbit/runtime-contracts";
import { WorkbenchSearchDialog } from "../features/search/WorkbenchSearchDialog";
import { isSessionHidden } from "../features/chat/lib/session-metadata";
import { LocaleProvider } from "../components/beui/lib/i18n";
import { englishWorkspaceMessages, workspaceShellMessages } from "../features/settings/lib/workspace-messages";
import { MotionConfig } from "motion/react";
import { readChatNavigation, saveChatNavigation } from "../features/chat/lib/chat-navigation-storage";
import { useSpaceNavigation } from "../features/agent-spaces/use-space-navigation";
import { useWorkbench } from "../features/workbench/use-workbench";
import { AgentEditor, type AgentEditorProps } from "../features/agents/components/AgentEditor";
import { AgentBuilderDialog } from "../features/agent-builder/AgentBuilderDialog";
import { ChatAgentDrawer } from "../features/chat/components/ChatAgentDrawer";
import { fetchAgents, type AgentProfile } from "../api/index";
import { ErrorNotice } from "../components/feedback/ErrorNotice";
import { getErrorMessage, UserInputError } from "../lib/errors/error-factory";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  settingsSectionFromHash,
  type SettingsSection,
} from "../features/settings/lib/settings-route";
import type { AppView } from "./types";
import { useChat } from "../features/chat/hooks/use-chat";
import { useAgents } from "../features/agents/hooks/use-agents";
import { useSkills } from "../features/skills/hooks/use-skills";
import { useWorkspacePreferences } from "../features/settings/hooks/use-workspace-preferences";
import { useProfile } from "../features/settings/hooks/use-profile";
import { AppSidebar } from "../components/layout/AppSidebar";
import { ChatApp } from "../components/beui/components/agents/chat-app";
import { defaultWorkspaceSidebarWidth } from "../components/layout/WorkspaceSidebarResize";
import { WorkspaceSidebarTrigger } from "../components/layout/WorkspaceSidebarTrigger";
import { WorkspaceTopBar } from "../components/layout/WorkspaceTopBar";
import { AnimatedSidebarInset } from "../components/beui/components/motion/animated-sidebar";
import { AgentView } from "../pages/AgentView";
import { SkillsView } from "../pages/SkillsView";
import { WorkflowBuilderView, type WorkflowBuilderHandle } from "../pages/WorkflowBuilderView";
import { SettingsView } from "../pages/SettingsView";

const WorkbenchView = lazy(() => import("../features/workbench/WorkbenchView").then(({ WorkbenchView }) => ({ default: WorkbenchView })));
const EvaluationsView = lazy(() => import("../features/evaluations/EvaluationsView").then(({ EvaluationsView }) => ({ default: EvaluationsView })));
const ChatView = lazy(() => import("../pages/ChatView").then(({ ChatView }) => ({ default: ChatView })));

/** 装配工作台页面、路由和各领域状态。 */
export function App() {
  const initialSettingsSection =
    typeof window === "undefined"
      ? null
      : settingsSectionFromHash(window.location.hash);
  const [evaluationSeed, setEvaluationSeed] = useState<EvaluationSeed>();
  const [view, setView] = useState<AppView>(
    initialSettingsSection ? "settings" : "chat",
  );
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(
    initialSettingsSection ?? "profile",
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const macSearchShortcut = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  const searchShortcut = macSearchShortcut ? "⌘⇧K" : "Ctrl+Shift+K";
  useEffect(() => {
    function onSearchShortcut(event: globalThis.KeyboardEvent) {
      const modifier = macSearchShortcut ? event.metaKey : event.ctrlKey;
      if (!modifier || !event.shiftKey || event.altKey || event.defaultPrevented || event.isComposing || event.key.toLowerCase() !== "k") return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      setSearchOpen(true);
    }
    window.addEventListener("keydown", onSearchShortcut);
    return () => window.removeEventListener("keydown", onSearchShortcut);
  }, [macSearchShortcut]);
  const [requestedAgentId, setRequestedAgentId] = useState<string | null>(null);
  const [agentCreating, setAgentCreating] = useState(false);
  const viewScroller = useRef<HTMLDivElement>(null);
  useEffect(() => { viewScroller.current?.scrollTo({ top: 0 }); }, [view, agentCreating]);
  const [builderMode, setBuilderMode] = useState<"closed" | "active" | "parked">("closed");
  const spaceDirectory = useSpaceNavigation();
  const [draftWorkspaceId, setDraftWorkspaceId] = useState<string>();
  const [builderAgentId, setBuilderAgentId] = useState<string>();
  const [chatMode, setChatMode] = useState<"workbench" | "business">(() =>
    readChatNavigation("mode", value => value === "business" || value === "workbench" ? value : undefined)
      ?? (readChatNavigation("activeSession", value => typeof value === "string" && !!value) ? "business" : "workbench"));
  useEffect(() => { saveChatNavigation("mode", chatMode); }, [chatMode]);
  const [chatAgentId, setChatAgentId] = useState("");
  const [configTarget, setConfigTarget] = useState<"manual" | { agentId: string } | null>(null);
  const [agentRequest, setAgentRequest] = useState<string>();
  const [workflowRequest, setWorkflowRequest] = useState<string>();
  const [topQuery, setTopQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const {
    skillRegistry,
    skillAuditEvents,
    installedSkills,
    skillRegistryRefreshing,
    skillUploadOpen,
    setSkillUploadOpen,
    refreshSkills, reloadLocalSkills,
    handleRefreshSkillRegistry,
    handleSkillAction,
    handleUploadSkillPackage,
  } = useSkills(setError);
  const {
    agents,
    activeAgent,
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
  } = useAgents();
  const workbenchActive = view === "chat" && chatMode === "workbench" && builderMode !== "active";
  const workbench = useWorkbench(async () => { await refreshAgentsSafely(); await reloadLocalSkills(); }, draftWorkspaceId, workbenchActive);
  const [requestedSkillId, setRequestedSkillId] = useState<string>();
  const workflowBuilder = useRef<WorkflowBuilderHandle>(null);
  const [requestedWorkflowId, setRequestedWorkflowId] = useState<string>();
  const {
    sessions,
    sessionItems,
    activeSession,
    activeSessionId,
    draft,
    setDraft,
    setLoadState,
    streamState,
    isBusy,
    sending,
    stop,
    notice,
    sessionSwitchLocked,
    textareaRef,
    refreshHealth,
    refreshSessions,
    startNewChat,
    loadState,
    selectSession,
    pinSession,
    sessionMetadata,
    removeSession,
    sendDraft,
  } = useChat(() => navigate("chat"), setError, draftWorkspaceId);
  const chatLocked = sessionSwitchLocked || workbench.switchingLocked;
  const workbenchId = workbench.id;
  const sidebarActiveId = chatMode === "workbench" ? (workbenchId ? `workbench:${workbenchId}` : null) : activeSessionId;
  const workbenchWorkspace = workbench.session ? workbench.session.workspaceId : workbench.sessions.find(item => item.id === workbenchId)?.workspaceId;
  const activeWorkspaceId = chatMode === "workbench" && workbenchId ? workbenchWorkspace ?? undefined
    : chatMode === "business" && activeSessionId ? spaceDirectory.assignments[activeSessionId] : draftWorkspaceId;
  const directory = { ...spaceDirectory, assignments: { ...spaceDirectory.assignments,
    ...Object.fromEntries(workbench.sessions.filter(item => item.workspaceId).map(item => [`workbench:${item.id}`, item.workspaceId!])),
  } };
  const conversations = [
    ...workbench.sessions.map(session => {
      const id = `workbench:${session.id}`;
      return { id, label: session.title, kind: "file" as const, pinned: sessionMetadata[id]?.pinned };
    }),
    ...sessionItems,
  ].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));

  function newWorkspaceChat(workspaceId?: string) {
    if (chatLocked) return;
    setBuilderMode(mode => mode === "closed" ? mode : "parked");
    setConfigTarget(null);
    setDraftWorkspaceId(workspaceId);
    workbench.reset();
    setChatMode("workbench");
    navigate("chat");
  }

  function openConversation(id: string) {
    if (chatLocked) return;
    setBuilderMode(mode => mode === "closed" ? mode : "parked");
    setConfigTarget(null);
    if (id.startsWith("workbench:")) {
      workbench.select(id.slice("workbench:".length));
      setChatMode("workbench");
      navigate("chat");
    } else {
      setChatMode("business");
      selectSession(id);
    }
  }

  async function openSearchResult(hit: WorkbenchSearchHit, signal: AbortSignal) {
    if (hit.kind === "workbench" || hit.kind === "session") {
      if (chatLocked) throw new UserInputError("请等当前对话操作完成，或先保存方案，再切换会话。");
      if (hit.kind === "session" && !sessions.some(session => session.id === hit.id)) await refreshSessions(signal);
      signal.throwIfAborted();
      openConversation(hit.kind === "workbench" ? `workbench:${hit.id}` : hit.id);
    } else if (hit.kind === "agent") {
      const current = agents.some(agent => agent.id === hit.id) ? agents : await refreshAgents(false, signal);
      signal.throwIfAborted();
      if (!current.some(agent => agent.id === hit.id)) throw new UserInputError("此 Agent 已不存在，请重新查找。");
      navigate("agent");
      setRequestedAgentId(hit.id);
    } else {
      if (!workflowBuilder.current) throw new UserInputError("Workflow 画布尚未就绪，请稍后重试。");
      await workflowBuilder.current.openDraft(hit.id, signal);
      signal.throwIfAborted();
      navigate("builder");
    }
  }

  const chatWorkspace = {
    workspaceName: directory.spaces.find(space => space.id === activeWorkspaceId)?.name,
    workspaces: directory.spaces, draftWorkspaceId, onWorkspaceChange: setDraftWorkspaceId,

  };

  const {
    profile,
    profileDraft,
    setProfileDraft,
    editingProfile,
    refreshProfile,
    toggleProfileEdit,
    cancelProfileEdit,
    saveProfile,
  } = useProfile(setError, view === "settings" && settingsSection === "profile");

  const preferenceOperationId = workbench.session?.operations.filter(operation => operation.status === "succeeded"
    && (operation.tool === "update_my_theme" || operation.tool === "update_my_motion_preference" || operation.tool === "update_my_interface_language")).at(-1)?.id;
  const { theme, reduceMotion, language, effectiveReducedMotion, saving: savingPreferences, preferenceError,
    handleThemeToggle, handleReduceMotionChange, handleLanguageChange } = useWorkspacePreferences(preferenceOperationId);

  async function bootstrap(): Promise<void> {
    setLoadState("loading");
    const profileResult = refreshProfile();
    const agentResult = refreshAgentsSafely(true);
    const skillsResult = refreshSkills();
    const runtimeResultsPromise = Promise.allSettled([
      refreshHealth(),
      refreshSessions(),
    ]);
    const businessResultsPromise = Promise.allSettled([
      profileResult,
      agentResult,
      skillsResult,
    ]);
    const [runtimeResults, businessResults] = await Promise.all([
      runtimeResultsPromise,
      businessResultsPromise,
    ]);
    const failedRuntime = runtimeResults.find(
      (result) => result.status === "rejected",
    );
    const failedBusiness = businessResults.find(
      (result) => result.status === "rejected",
    );

    if (failedRuntime?.status === "rejected") {
      setError(
        getErrorMessage(failedRuntime.reason),
      );
    } else if (failedBusiness?.status === "rejected") {
      setError(
        getErrorMessage(failedBusiness.reason),
      );
    } else {
      setError(null);
    }
    setLoadState("idle");
  }

  function openSettings(section: SettingsSection): void {
    setTopQuery("");
    setSettingsSection(section);
    setView("settings");
    window.location.hash = `settings/${section}`;
  }

  function backToChat(): void {
    setView("chat");
    if (window.location.hash.startsWith("#settings")) {
      window.history.pushState(
        "",
        document.title,
        window.location.pathname + window.location.search,
      );
    }
  }

  useEffect(() => {
    void bootstrap();
  }, []);

  useEffect(() => {
    function handleHashChange(): void {
      const nextSection = settingsSectionFromHash(window.location.hash);
      if (nextSection) {
        setSettingsSection(nextSection);
        setView("settings");
        return;
      }
      setView((current) => (current === "settings" ? "chat" : current));
    }
    window.addEventListener("hashchange", handleHashChange);
    window.addEventListener("popstate", handleHashChange);
    return () => {
      window.removeEventListener("hashchange", handleHashChange);
      window.removeEventListener("popstate", handleHashChange);
    };
  }, []);

  function navigate(view: AppView): void {
    setView(view);
    setEvaluationSeed(undefined);
    if (view === "chat") setBuilderMode(mode => mode === "active" ? "parked" : mode);
    setAgentCreating(false);
    setConfigTarget(null);
    setRequestedAgentId(null);
    setTopQuery("");
    if (window.location.hash.startsWith("#settings")) {
      window.history.pushState("", document.title, window.location.pathname + window.location.search);
    }
  }

  function openEvaluation(seed: EvaluationSeed) {
    navigate("evaluations");
    setEvaluationSeed(seed);
  }

  function openChatTask(task: "agent" | "builder", requirement: string) {
    const input = requirement.trim();
    if (task === "agent") {
      setBuilderAgentId(undefined);
      setAgentRequest(input);
      setBuilderMode("active");
    } else {
      setWorkflowRequest(input);
      navigate("builder");
    }
  }

  function openChatConfig(agent: AgentProfile) {
    selectAgent(agent);
    setConfigTarget({ agentId: agent.id });
  }

  async function openBuiltAgent(id: string) {
    const saved = (await fetchAgents()).find(agent => agent.id === id);
    if (!saved) throw new Error("找不到刚保存的 Agent。");
    await refreshAgentsSafely();
    setChatMode("business");
    setChatAgentId(id);
    setBuilderMode("parked");
    openChatConfig(saved);
  }

  const editingAgent = configTarget && typeof configTarget === "object" && activeAgent?.id === configTarget.agentId
    ? activeAgent
    : null;
  const editConfiguration = Boolean(editingAgent || (configTarget === "manual" && isNewAgentDraft));

  const agentEditor: Omit<AgentEditorProps, "activeAgent" | "onBack" | "onTestStatus"> = {
    draft: agentDraft,
    isNewDraft: isNewAgentDraft,
    saving: agentSaving,
    error: agentError,
    installedSkills,
    skillPreflight: agentSkillPreflight,
    skillPreflightLoading: agentSkillPreflightLoading,
    onDraftChange: handleAgentDraftChange,
    onResolveAgentSkills: () => void handleResolveAgentSkills(),
    onSaveAgent: handleSaveAgent,
    onDiscardDraft: discardAgentDraft,
    onDeleteAgent: agent => {
      void handleDeleteAgent(agent).then(deleted => {
        if (!deleted) return;
        setConfigTarget(null);
        setChatAgentId(current => current === agent.id ? "" : current);
      });
    },
    onBuild: () => { if (!editingAgent) return; if (chatMode === "workbench") { workbench.setDraft(`请为已有卡片 ${editingAgent.id} 开启配置设计任务，先读取最新配置，再和我确认需要调整的内容。`); setConfigTarget(null); return; } setBuilderAgentId(editingAgent.id); setConfigTarget(null); setBuilderMode("active"); },
    onRefresh: () => void refreshAgentsSafely(),
  };

  const shell = language === "en-US" ? englishWorkspaceMessages.workspaceShell : workspaceShellMessages;
  const topMeta: Record<AppView, { title: string; search?: string }> = {
    chat: { title: shell.chat },
    agent: {
      title: agentCreating ? shell.newAgent : "Agent",
      search: agentCreating ? undefined : shell.searchAgents,
    },
    skills: {
      title: "Skills",
      search: shell.searchSkills,
    },
    builder: { title: "Workflow", search: shell.searchWorkflows },
    settings: { title: shell.settings },
    evaluations: { title: "评测" },
  };

  return (
    <LocaleProvider locale={language} messages={language === "en-US" ? englishWorkspaceMessages : undefined}>
    <MotionConfig reducedMotion={effectiveReducedMotion ? "always" : "never"} skipAnimations={effectiveReducedMotion}>
    <div className="orbit-studio compact-console">
      <ChatApp sidebarWidth={`var(--workspace-sidebar-width, ${defaultWorkspaceSidebarWidth}px)`} className="workspace-frame h-full" labels={{ toggle: shell.toggleSidebar, close: shell.closeSidebar }}>
        <AppSidebar
          current={view}
          theme={theme}
          onNavigate={navigate}
          onSettings={() => openSettings("profile")}
          onThemeToggle={handleThemeToggle}
          newChatDisabled={chatLocked}
          activeSessionId={view === "chat" ? sidebarActiveId : null}
          spaceTree={{ directory, conversations, activeWorkspaceId, onNewChat: newWorkspaceChat, onPin: pinSession,
            onMove: (id, workspaceId) => id.startsWith("workbench:") ? workbench.move(id.slice("workbench:".length), workspaceId) : directory.move(id, workspaceId),
            onDelete: async id => {
              if (id.startsWith("workbench:")) { await workbench.remove(id.slice("workbench:".length)); return; }
              await removeSession(id);
              directory.forget(id);
            },
          }}
          onMoreSessions={workbench.nextCursor ? () => void workbench.refreshSessions(true).catch(cause => setError(getErrorMessage(cause))) : undefined}
          onNewChat={() => newWorkspaceChat()}
          onSearch={() => setSearchOpen(true)}
          searchShortcut={searchShortcut}
          onSelectSession={openConversation}
        />
        <AnimatedSidebarInset className="workspace-main min-h-0 bg-background">
          {view === "chat" ? null : <WorkspaceTopBar
            title={topMeta[view].title}
            searchPlaceholder={topMeta[view].search}
            query={topQuery}
            onQueryChange={setTopQuery}
          />}
          <div className={view === "chat" ? "view workspace-chat-view" : "view"} ref={viewScroller}>
            {preferenceError ? <ErrorNotice message={preferenceError} /> : null}
            {error && view !== "chat" && !(view === "agent" && error === agentError) ? (
              <ErrorNotice message={error} onRetry={() => void bootstrap()} />
            ) : null}
            <div className="h-full min-h-0" hidden={!workbenchActive}>
              <Suspense fallback={<p role="status">{shell.loadAssistant}</p>}><WorkbenchView {...chatWorkspace} workspaceId={activeWorkspaceId} workbench={workbench} active={workbenchActive}
                onAgent={id => { const agent = agents.find(agent => agent.id === id); if (agent) openChatConfig(agent); else void refreshAgentsSafely(); }}
                onSkill={id => { setRequestedSkillId(id); navigate("skills"); }} onOpenWorkflow={id => { setRequestedWorkflowId(id); navigate("builder"); }} onModels={() => openSettings("models")} /></Suspense>
            </div>
            {view === "chat" && chatMode === "business" && builderMode !== "active" ? (
              <Suspense fallback={<p role="status">{shell.loadChat}</p>}>
                <ChatView
                  agents={agents}
                  selectedAgentId={chatAgentId}
                  onConfig={openChatConfig}
                  {...chatWorkspace}
                  sending={sending}
                  onStop={stop}
                  notice={notice}
                  activeSession={activeSession}
                  activeSessionId={activeSessionId}
                  draft={draft}
                  isBusy={isBusy}
                  loading={loadState === "loading"}
                  error={error}
                  textareaRef={textareaRef}
                  onDraftChange={setDraft}
                  onSend={agent => sendDraft(agent)}
                  onTask={openChatTask}
                  onBootstrap={() => void bootstrap()}
                />
              </Suspense>
            ) : null}
            {builderMode !== "closed" ? (
              <div className="home-agent-builder" hidden={view !== "chat" || builderMode !== "active"}>
                <AgentBuilderDialog key={builderAgentId ?? "new"} agentId={builderAgentId} inline sidebarTrigger={<WorkspaceSidebarTrigger />} active={view === "chat" && builderMode === "active"} chatRequest={agentRequest} onConsumeChatRequest={() => setAgentRequest(undefined)}
                  onClose={() => setBuilderMode("closed")} onManual={() => { handleCreateAgent(); setConfigTarget("manual"); }} onApplied={refreshAgentsSafely} onOpenAgent={openBuiltAgent} />
              </div>
            ) : null}
            {view === "chat" && editConfiguration ? <ChatAgentDrawer open
              onClose={() => setConfigTarget(null)}
              editor={{
                ...agentEditor,
                activeAgent: editingAgent,
                onSaveAgent: async () => {
                  const saved = await handleSaveAgent();
                  if (saved && isNewAgentDraft) {
                    setChatAgentId(saved.id);
                    setBuilderMode("parked");
                    setConfigTarget({ agentId: saved.id });
                  }
                  return saved;
                },
              }}
            /> : null}
            {view === "agent" && agentCreating ? (
              <section className="view-pad" aria-label="新建 Agent">
                <AgentEditor {...agentEditor} activeAgent={null}
                  backLabel="返回 Agent 列表"
                  onBack={() => setAgentCreating(false)}
                  onTestStatus={() => {}}
                  onSaveAgent={async () => {
                    const saved = await handleSaveAgent();
                    if (saved) {
                      setAgentCreating(false);
                      setTopQuery("");
                      setRequestedAgentId(saved.id);
                    }
                    return saved;
                  }}
                />
              </section>
            ) : null}
            <AgentView
              onCreate={() => {
                handleCreateAgent();
                setRequestedAgentId(null);
                setAgentCreating(true);
              }}
              requestedAgentId={requestedAgentId}
              onCloseRequestedAgent={() => setRequestedAgentId(null)}
              onEvaluate={id => openEvaluation({ kind: "agent", id })}
              onChat={agent => {
                if (chatLocked) return;
                setDraftWorkspaceId(undefined);
                setChatMode("business");
                startNewChat();
                setBuilderMode(mode => mode === "closed" ? mode : "parked");
                setChatAgentId(agent.id);
              }}
              active={view === "agent" && !agentCreating}
              agents={agents}
              query={topQuery}
              error={agentError}
              onClearQuery={() => setTopQuery("")}
              onRefresh={() => refreshAgentsSafely(true)}
            />
            <SkillsView onEvaluate={skillId => openEvaluation({ kind: "skill", skillId })} requestedSkillId={requestedSkillId} onConsumeSkill={() => setRequestedSkillId(undefined)}
              active={view === "skills"}
              skills={skillRegistry}
              agents={agents}
              auditEvents={skillAuditEvents}
              query={topQuery}
              registryRefreshing={skillRegistryRefreshing}
              uploadOpen={skillUploadOpen}
              onUploadOpenChange={setSkillUploadOpen}
              onSkillAction={(skill, version) => void handleSkillAction(skill, version)}
              onUploadPackage={handleUploadSkillPackage}
              onRefreshRegistry={() => void handleRefreshSkillRegistry()}
            />
            {view === "evaluations" && <Suspense fallback={<p role="status">正在打开评测…</p>}><EvaluationsView seed={evaluationSeed} /></Suspense>}
            <WorkflowBuilderView onEvaluate={id => openEvaluation({ kind: "workflow", id })} ref={workflowBuilder} requestedWorkflowId={requestedWorkflowId} onConsumeWorkflow={() => setRequestedWorkflowId(undefined)} onAgentsChanged={refreshAgentsSafely} chatRequest={workflowRequest} onConsumeChatRequest={() => setWorkflowRequest(undefined)} active={view === "builder"} query={topQuery} theme={theme} onThemeToggle={handleThemeToggle} />
            <SettingsView
              onModelCatalogChanged={() => void workbench.refreshCatalog()}
              onOpenAgent={id => {
                const agent = agents.find(item => item.id === id);
                if (!agent) return;
                navigate("agent");
                setRequestedAgentId(id);
              }}
              active={view === "settings"}
              activeSection={settingsSection}
              sessionCount={sessions.length}
              streamState={streamState}
              theme={theme}
              reduceMotion={reduceMotion}
              language={language}
              onLanguageChange={handleLanguageChange}
              savingPreferences={savingPreferences}
              onReduceMotionChange={handleReduceMotionChange}
              editingProfile={editingProfile}
              profile={profile}
              profileDraft={profileDraft}
              onBack={backToChat}
              onCancelProfileEdit={cancelProfileEdit}
              onProfileDraftChange={setProfileDraft}
              onSaveProfile={() => void saveProfile()}
              onSectionChange={openSettings}
              onToggleProfileEdit={toggleProfileEdit}
              onThemeToggle={handleThemeToggle}
            />
          </div>
        </AnimatedSidebarInset>
      </ChatApp>
      {searchOpen && <WorkbenchSearchDialog shortcut={searchShortcut} onClose={() => setSearchOpen(false)} onOpenResult={openSearchResult}
        workspaceName={hit => {
          const id = hit.kind === "workbench" ? hit.workspaceId : hit.kind === "session" ? spaceDirectory.assignments[hit.id] : undefined;
          return spaceDirectory.spaces.find(space => space.id === id)?.name;
        }}
        isVisible={hit => hit.kind !== "session" || !isSessionHidden(hit.id, sessionMetadata)} />}
    </div>
    </MotionConfig>
    </LocaleProvider>
  );
}
