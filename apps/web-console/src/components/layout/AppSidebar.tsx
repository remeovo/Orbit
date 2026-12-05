import { Bot, Boxes, Cpu, MessageSquare, Moon, Settings, Sun, Workflow, X } from "lucide-react";
import type { AppView } from "../../app/types";
import type { HealthStatus, UserProfile } from "../../api/index";
import type { SettingsSection } from "../../features/settings/lib/settings-route";
import type { ThemeMode } from "../../features/settings/lib/theme";
import { BrandMark } from "../BrandMark";
import type { SidebarResource } from "../beui/components/agents/ai-sidebar";
import {
  AnimatedSidebar,
  AnimatedSidebarClose,
  AnimatedSidebarContent,
  AnimatedSidebarFooter,
  AnimatedSidebarHeader,
  AnimatedSidebarMenu,
  AnimatedSidebarMenuButton,
  AnimatedSidebarMenuItem,
} from "../beui/components/motion/animated-sidebar";
import { useAnimatedSidebar } from "../beui/components/motion/animated-sidebar/context";
import { WorkspaceSessionTree } from "./WorkspaceSessionTree";

type SidebarProps = {
  view: AppView;
  settingsSection: SettingsSection;
  health: HealthStatus | null;
  sessionGroups: SidebarResource[];
  activeSessionId: string | null;
  profile: UserProfile;
  theme: ThemeMode;
  onThemeToggle: () => void;
  onNavigate: (view: AppView) => void;
  onOpenSettings: (section: SettingsSection) => void;
  onSelectSession: (id: string) => void;
};

const workspaceNav = [
  { label: "Agent", view: "agent", icon: Bot },
  { label: "对话", view: "chat", icon: MessageSquare },
  { label: "工作流", view: "builder", icon: Workflow },
  { label: "技能", view: "skills", icon: Boxes },
] as const;

/** Orbit 导航、会话历史与运行状态。 */
export function AppSidebar({
  view, settingsSection, health, sessionGroups, activeSessionId, profile, theme,
  onThemeToggle, onNavigate, onOpenSettings, onSelectSession,
}: SidebarProps) {
  const { isMobile, setOpenMobile } = useAnimatedSidebar();
  const ThemeIcon = theme === "dark" ? Sun : Moon;
  const themeLabel = theme === "dark" ? "切换浅色主题" : "切换深色主题";
  const modelSettingsActive = view === "settings" && settingsSection === "models";

  return (
    <AnimatedSidebar ariaLabel="Orbit 工作台侧栏" collapsible="offcanvas" className="orbit-sidebar" panelClassName="orbit-sidebar-panel h-full">
      <AnimatedSidebarHeader className="orbit-sidebar-heading">
        <a href="/" className="orbit-sidebar-brand"><BrandMark size={21} aria-hidden="true" />Orbit</a>
        {isMobile ? <AnimatedSidebarClose className="orbit-sidebar-icon"><X size={18} aria-hidden="true" /></AnimatedSidebarClose> : null}
      </AnimatedSidebarHeader>
      <AnimatedSidebarContent className="orbit-sidebar-body">
        <nav aria-label="工作台导航">
          <AnimatedSidebarMenu>
            {workspaceNav.map(({ view: target, label, icon: Icon }) => (
              <AnimatedSidebarMenuItem key={target}>
                <AnimatedSidebarMenuButton className="orbit-nav-button" icon={<Icon aria-hidden="true" />} isActive={view === target} onSelect={() => onNavigate(target)}>
                  {label}
                </AnimatedSidebarMenuButton>
              </AnimatedSidebarMenuItem>
            ))}
            <AnimatedSidebarMenuItem>
              <AnimatedSidebarMenuButton className="orbit-nav-button" icon={<Settings aria-hidden="true" />} isActive={view === "settings" && !modelSettingsActive} onSelect={() => onOpenSettings("profile")}>
                设置
              </AnimatedSidebarMenuButton>
            </AnimatedSidebarMenuItem>
          </AnimatedSidebarMenu>
        </nav>
        <WorkspaceSessionTree groups={sessionGroups} activeId={activeSessionId} onSelect={(id) => {
          onSelectSession(id);
          if (isMobile) setOpenMobile(false);
        }} />
      </AnimatedSidebarContent>
      <AnimatedSidebarFooter className="orbit-sidebar-footer">
        <AnimatedSidebarMenu>
          <AnimatedSidebarMenuItem>
            <AnimatedSidebarMenuButton className="orbit-nav-button orbit-nav-secondary" icon={<Cpu aria-hidden="true" />} isActive={modelSettingsActive} onSelect={() => onOpenSettings("models")}>
              模型配置
            </AnimatedSidebarMenuButton>
          </AnimatedSidebarMenuItem>
        </AnimatedSidebarMenu>
        <div className="orbit-sidebar-account">
          <button type="button" className="orbit-sidebar-profile" onClick={() => {
            onOpenSettings("profile");
            if (isMobile) setOpenMobile(false);
          }}>
            <span className="orbit-profile-initial" aria-hidden="true">{(profile.displayName || "O").slice(0, 1)}</span>
            <span>{profile.displayName || "Orbit 用户"}</span>
          </button>
          <button type="button" className="orbit-sidebar-icon" aria-label={themeLabel} title={themeLabel} onClick={onThemeToggle}>
            <ThemeIcon size={17} aria-hidden="true" />
          </button>
        </div>
        <span className="orbit-sidebar-status" role="status">
          <span className={health?.ok ? "is-connected" : ""} aria-hidden="true" />
          {health ? health.ok ? "运行时已连接" : "运行时未连接" : "正在检查运行时"}
        </span>
      </AnimatedSidebarFooter>
    </AnimatedSidebar>
  );
}
