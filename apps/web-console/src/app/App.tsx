import { ErrorNotice } from "../components/feedback/ErrorNotice";
import { getErrorMessage } from "../lib/errors/error-factory";
import { lazy, Suspense, useEffect, useState } from "react";
import {
  appRouteFromPathname,
  appRoutePath,
  type AppRoute,
} from "./app-route";
import {
  settingsSectionFromHash,
  type SettingsSection,
} from "../features/settings/lib/settings-route";
import type { AppView } from "./types";
import { streamLabel } from "../features/chat/lib/chat-format";
import { useChat } from "../features/chat/hooks/use-chat";
import { useAgents } from "../features/agents/hooks/use-agents";
import { useSkills } from "../features/skills/hooks/use-skills";
import { useProfile } from "../features/settings/hooks/use-profile";
import { LandingPage } from "../pages/LandingPage";
import { AppSidebar } from "../components/layout/AppSidebar";
import { WorkspaceTopBar } from "../components/layout/WorkspaceTopBar";
import { AnimatedSidebarInset, AnimatedSidebarProvider } from "../components/beui/components/motion/animated-sidebar";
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
  const [route, setRoute] = useState<AppRoute>(() =>
    typeof window === "undefined"
      ? "workspace"
      : appRouteFromPathname(window.location.pathname),
  );
  const [view, setView] = useState<AppView>(
    initialSettingsSection ? "settings" : "agent",
  );
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(
    initialSettingsSection ?? "profile",
  );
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
    activeAgentId,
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
  } = useAgents(() => setView("agent"));
  const {
    health,
    sessions,
    visibleSessions,
    sessionGroups,
    activeSession,
    activeSessionId,
    draft,
    setDraft,
    setLoadState,
    streamState,
    isBusy,
    sessionSwitchLocked,
    textareaRef,
    refreshHealth,
    refreshSessions,
    handleCreateSession,
    selectSession,
    sendDraft,
    handleComposerKeyDown,
  } = useChat(activeAgent, () => navigate("chat"), setError);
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
      refreshSessions(true),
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
    setRoute("workspace");
    if (window.location.pathname !== appRoutePath("workspace")) {
      window.history.pushState(
        "",
        document.title,
        `${appRoutePath("workspace")}#settings/${section}`,
      );
      return;
    }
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
    function handlePopState(): void {
      const nextRoute = appRouteFromPathname(window.location.pathname);
      setRoute(nextRoute);
      if (nextRoute === "workspace") {
        const nextSection = settingsSectionFromHash(window.location.hash);
        if (nextSection) {
          setSettingsSection(nextSection);
          setView("settings");
          return;
        }
        setView((current) => (current === "settings" ? "chat" : current));
      }
    }
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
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
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);

  function navigate(view: AppView): void {
    setView(view);
    setTopQuery("");
    if (window.location.hash.startsWith("#settings")) {
      window.history.pushState("", document.title, window.location.pathname + window.location.search);
    }
  }

  const topMeta: Record<AppView, { title: string; status?: string; search?: string; primary?: string; action?: () => void }> = {
    chat: {
      title: activeSession?.agent ? `与 ${activeSession.agent.name} 对话` : "对话",
      status: streamLabel(streamState),
      primary: "新建会话",
      action: () => void handleCreateSession(),
    },
    agent: {
      title: "Agent",
      search: "搜索 Agent…",
      primary: "新建 Agent",
      action: handleCreateAgent,
    },
    skills: {
      title: "技能",
      search: "搜索技能…",
      primary: "上传技能包",
      action: () => setSkillUploadOpen(true),
    },
    builder: { title: "工作流", search: "搜索工作流…" },
    settings: { title: "设置" },
  };

  if (route === "landing") {
    return <LandingPage />;
  }

  return (
    <div className="orbit-studio compact-console">
      <AnimatedSidebarProvider className="workspace-frame h-full min-h-0" labels={{ toggle: "切换侧栏", close: "关闭侧栏" }}>
        <AppSidebar
          view={view}
          settingsSection={settingsSection}
          health={health}
          sessionGroups={sessionGroups}
          activeSessionId={view === "chat" ? activeSessionId : null}
          profile={profile}
          theme={theme}
          onThemeToggle={handleThemeToggle}
          onNavigate={navigate}
          onOpenSettings={openSettings}
          onSelectSession={selectSession}
        />
        <AnimatedSidebarInset className="workspace-main min-h-0">
          <WorkspaceTopBar
            title={topMeta[view].title}
            status={topMeta[view].status}
            primary={topMeta[view].primary}
            primaryDisabled={view === "chat" && sessionSwitchLocked}
            searchPlaceholder={topMeta[view].search}
            query={topQuery}
            onQueryChange={setTopQuery}
            onPrimary={topMeta[view].action}
          />
          <div className="view">
            {error && view !== "chat" && !(view === "agent" && error === agentError) ? (
              <ErrorNotice message={error} onRetry={() => void bootstrap()} />
            ) : null}
            {view === "chat" ? (
              <Suspense fallback={<p role="status">正在加载对话…</p>}>
                <ChatView
                  activeAgent={activeAgent}
                  activeSession={activeSession}
                  activeSessionId={activeSessionId}
                  messages={activeSession?.messages ?? []}
                  draft={draft}
                  isBusy={isBusy}
                  sessionSwitchLocked={sessionSwitchLocked}
                  error={error}
                  streamState={streamState}
                  health={health}
                  textareaRef={textareaRef}
                  onDraftChange={setDraft}
                  onSend={() => void sendDraft()}
                  onComposerKeyDown={handleComposerKeyDown}
                  onCreateSession={() => void handleCreateSession()}
                  onBootstrap={() => void bootstrap()}
                />
              </Suspense>
            ) : null}
            <AgentView
              active={view === "agent"}
              agents={agents}
              query={topQuery}
              onClearQuery={() => setTopQuery("")}
              sessions={visibleSessions}
              activeAgentId={activeAgentId}
              onSelectAgent={selectAgent}
              draft={agentDraft}
              activeAgent={activeAgent}
              isNewDraft={isNewAgentDraft}
              error={agentError}
              saving={agentSaving}
              installedSkills={installedSkills}
              skillPreflight={agentSkillPreflight}
              skillPreflightLoading={agentSkillPreflightLoading}
              onDraftChange={handleAgentDraftChange}
              onResolveAgentSkills={() => void handleResolveAgentSkills()}
              onSaveAgent={handleSaveAgent}
              onDiscardDraft={discardAgentDraft}
              onDeleteAgent={(agent) => void handleDeleteAgent(agent)}
              onNewAgent={() => void handleCreateAgent()}
              onRefresh={() => void refreshAgentsSafely(true)}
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
              onSkillAction={(skill) => void handleSkillAction(skill)}
              onUploadPackage={(input) => void handleUploadSkillPackage(input)}
              onRefreshRegistry={() => void handleRefreshSkillRegistry()}
            />
            <SopBuilderView active={view === "builder"} query={topQuery} theme={theme} onThemeToggle={handleThemeToggle} />
            <SettingsView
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
      </AnimatedSidebarProvider>
    </div>
  );
}
