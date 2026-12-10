import { PublicSpacePanel } from "../features/agent-spaces/PublicSpacePanel";
import { useSpaceNavigation } from "../features/agent-spaces/use-space-navigation";
import { AgentEditor, type AgentEditorProps } from "../features/agents/components/AgentEditor";
import { AgentBuilderDialog } from "../features/agent-builder/AgentBuilderDialog";
import { ChatAgentDrawer } from "../features/chat/components/ChatAgentDrawer";
import { fetchAgents, type AgentProfile } from "../api/index";
import { ErrorNotice } from "../components/feedback/ErrorNotice";
import { getErrorMessage } from "../lib/errors/error-factory";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  settingsSectionFromHash,
  type SettingsSection,
} from "../features/settings/lib/settings-route";
import type { AppView } from "./types";
import { useChat } from "../features/chat/hooks/use-chat";
import { useAgents } from "../features/agents/hooks/use-agents";
import { useSkills } from "../features/skills/hooks/use-skills";
import { useProfile } from "../features/settings/hooks/use-profile";
import { AppSidebar } from "../components/layout/AppSidebar";
import { ChatApp } from "../components/beui/components/agents/chat-app";
import { defaultWorkspaceSidebarWidth } from "../components/layout/WorkspaceSidebarResize";
import { WorkspaceSidebarTrigger } from "../components/layout/WorkspaceSidebarTrigger";
import { WorkspaceTopBar } from "../components/layout/WorkspaceTopBar";
import { AnimatedSidebarInset } from "../components/beui/components/motion/animated-sidebar";
import { AgentView } from "../pages/AgentView";
import { SkillsView } from "../pages/SkillsView";
import { SopBuilderView } from "../pages/SopBuilderView";
import { SettingsView } from "../pages/SettingsView";

const ChatView = lazy(() => import("../pages/ChatView").then(({ ChatView }) => ({ default: ChatView })));

/** 装配工作台页面、路由和各领域状态。 */
export function App() {
  const initialSettingsSection =
    typeof window === "undefined"
      ? null
      : settingsSectionFromHash(window.location.hash);
  const [view, setView] = useState<AppView>(
    initialSettingsSection ? "settings" : "chat",
  );
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(
    initialSettingsSection ?? "profile",
  );
  const [requestedAgentId, setRequestedAgentId] = useState<string | null>(null);
  const [agentCreating, setAgentCreating] = useState(false);
  const viewScroller = useRef<HTMLDivElement>(null);
  useEffect(() => { viewScroller.current?.scrollTo({ top: 0 }); }, [view, agentCreating]);
  const [builderMode, setBuilderMode] = useState<"closed" | "active" | "parked">("closed");
  const spaceDirectory = useSpaceNavigation();
  const [draftWorkspaceId, setDraftWorkspaceId] = useState<string>();
  const [chatAgentId, setChatAgentId] = useState("");
  const [configTarget, setConfigTarget] = useState<"manual" | { agentId: string } | null>(null);
  const [publicSpaceOpen, setPublicSpaceOpen] = useState(false);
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
    refreshSkills,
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
    selectAgent,
    handleCreateAgent,
    handleAgentDraftChange,
    handleResolveAgentSkills,
    handleSaveAgent,
    handleDeleteAgent,
    discardAgentDraft,
  } = useAgents();
  const {
    health,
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
    removeSession,
    sendDraft,
  } = useChat(() => navigate("chat"), setError, draftWorkspaceId);
  const activeWorkspaceId = activeSessionId ? spaceDirectory.assignments[activeSessionId] : draftWorkspaceId;

  function newWorkspaceChat(workspaceId?: string) {
    setBuilderMode(mode => mode === "closed" ? mode : "parked");
    setChatAgentId("");
    setDraftWorkspaceId(workspaceId);
    startNewChat();
  }

  const {
    profile,
    profileDraft,
    setProfileDraft,
    editingProfile,
    theme,
    refreshProfile,
    handleThemeToggle,
    toggleProfileEdit,
    cancelProfileEdit,
    saveProfile,
  } = useProfile(setError);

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
    if (view === "chat") setBuilderMode(mode => mode === "active" ? "parked" : mode);
    setAgentCreating(false);
    setConfigTarget(null);
    setRequestedAgentId(null);
    setTopQuery("");
    if (window.location.hash.startsWith("#settings")) {
      window.history.pushState("", document.title, window.location.pathname + window.location.search);
    }
  }

  function openChatTask(task: "agent" | "builder", requirement: string) {
    const input = requirement.trim();
    if (task === "agent") {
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
    onRefresh: () => void refreshAgentsSafely(),
  };

  const topMeta: Record<AppView, { title: string; search?: string }> = {
    chat: { title: "对话" },
    agent: {
      title: agentCreating ? "新建 Agent" : "Agent",
      search: agentCreating ? undefined : "搜索 Agent…",
    },
    skills: {
      title: "Skills",
      search: "搜索技能…",
    },
    builder: { title: "Workflow", search: "搜索工作流…" },
    settings: { title: "设置" },
  };

  return (
    <div className="orbit-studio compact-console">
      <ChatApp sidebarWidth={`var(--workspace-sidebar-width, ${defaultWorkspaceSidebarWidth}px)`} className="workspace-frame h-full" labels={{ toggle: "切换侧栏", close: "关闭侧栏" }}>
        <AppSidebar
          current={view}
          theme={theme}
          onNavigate={navigate}
          onSettings={() => openSettings("profile")}
          onThemeToggle={handleThemeToggle}
          newChatDisabled={sessionSwitchLocked}
          activeSessionId={view === "chat" ? activeSessionId : null}
          spaceTree={{ directory: spaceDirectory, conversations: sessionItems, activeWorkspaceId, onNewChat: newWorkspaceChat,
            onPin: pinSession, onDelete: async id => { await removeSession(id); spaceDirectory.forget(id); } }}
          onNewChat={() => newWorkspaceChat()}
          onSelectSession={id => { setBuilderMode(mode => mode === "closed" ? mode : "parked"); selectSession(id); }}
        />
        <AnimatedSidebarInset className="workspace-main min-h-0 bg-background">
          {view === "chat" ? null : <WorkspaceTopBar
            title={topMeta[view].title}
            searchPlaceholder={topMeta[view].search}
            query={topQuery}
            onQueryChange={setTopQuery}
          />}
          <div className={view === "chat" ? "view workspace-chat-view" : "view"} ref={viewScroller}>
            {error && view !== "chat" && !(view === "agent" && error === agentError) ? (
              <ErrorNotice message={error} onRetry={() => void bootstrap()} />
            ) : null}
            {view === "chat" && builderMode !== "active" ? (
              <Suspense fallback={<p role="status">正在加载对话…</p>}>
                <ChatView
                  agents={agents}
                  selectedAgentId={chatAgentId}
                  onConfig={openChatConfig}
                  onTogglePublicSpace={() => setPublicSpaceOpen(open => !open)}
                  publicSpace={publicSpaceOpen ? <PublicSpacePanel
                    conversations={spaceDirectory.ready ? sessionItems.filter(item => !Object.hasOwn(spaceDirectory.assignments, item.id)) : undefined}
                    error={spaceDirectory.error} onRetry={() => void spaceDirectory.load()}
                    activeId={activeSessionId} locked={sessionSwitchLocked}
                    onClose={() => setPublicSpaceOpen(false)}
                    onNewChat={() => { newWorkspaceChat(); setPublicSpaceOpen(false); }}
                    onOpenChat={id => { selectSession(id); setPublicSpaceOpen(false); }} /> : undefined}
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
                  workspaceName={spaceDirectory.spaces.find(space => space.id === activeWorkspaceId)?.name}
                  workspaces={spaceDirectory.spaces}
                  draftWorkspaceId={draftWorkspaceId}
                  onWorkspaceChange={setDraftWorkspaceId}
                  onSend={agent => sendDraft(agent, draftWorkspaceId ? {
                    id: draftWorkspaceId, onCreated: id => spaceDirectory.assign(id, draftWorkspaceId),
                  } : undefined)}
                  onTask={openChatTask}
                  onBootstrap={() => void bootstrap()}
                />
              </Suspense>
            ) : null}
            {builderMode !== "closed" ? (
              <div className="home-agent-builder" hidden={view !== "chat" || builderMode !== "active"}>
                <AgentBuilderDialog inline sidebarTrigger={<WorkspaceSidebarTrigger />} active={view === "chat" && builderMode === "active"} chatRequest={agentRequest} onConsumeChatRequest={() => setAgentRequest(undefined)}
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
              onChat={agent => {
                if (sessionSwitchLocked) return;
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
            <SkillsView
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
            <SopBuilderView chatRequest={workflowRequest} onConsumeChatRequest={() => setWorkflowRequest(undefined)} active={view === "builder"} query={topQuery} theme={theme} onThemeToggle={handleThemeToggle} />
            <SettingsView
              onOpenAgent={id => {
                const agent = agents.find(item => item.id === id);
                if (!agent) return;
                navigate("agent");
                setRequestedAgentId(id);
              }}
              active={view === "settings"}
              activeSection={settingsSection}
              health={health}
              sessionCount={sessions.length}
              streamState={streamState}
              theme={theme}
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
    </div>
  );
}
