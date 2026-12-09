import { Bot, Boxes, Moon, Settings, SquarePen, Sun, Workflow } from "lucide-react";
import type { AppView } from "../../app/types";
import type { ThemeMode } from "../../features/settings/lib/theme";
import type { SidebarResource } from "../beui/components/agents/ai-sidebar";
import {
  AnimatedSidebar,
  AnimatedSidebarContent,
  useAnimatedSidebar,
} from "../beui/components/motion/animated-sidebar";
import { Button } from "../beui/components/motion/button/base";
import { Tooltip } from "../beui/components/motion/tooltip";
import { WorkspaceSidebarResize } from "./WorkspaceSidebarResize";
import { WorkspaceSessionTree } from "./WorkspaceSessionTree";

type SidebarProps = {
  current: AppView;
  theme: ThemeMode;
  newChatDisabled: boolean;
  sessionGroups: SidebarResource[];
  activeSessionId: string | null;
  onNavigate: (view: AppView) => void;
  onSettings: () => void;
  onThemeToggle: () => void;
  onNewChat: () => void;
  onSelectSession: (id: string) => void;
  onMoreSessions?: () => void;
};

const destinations = [
  { view: "agent", label: "Agent", icon: Bot },
  { view: "builder", label: "Workflow", icon: Workflow },
  { view: "skills", label: "Skills", icon: Boxes },
] as const;

/** BeUI 侧栏中的图标导航与会话历史。 */
export function AppSidebar({
  current, theme, newChatDisabled, sessionGroups, activeSessionId,
  onNavigate, onSettings, onThemeToggle, onNewChat, onSelectSession, onMoreSessions,
}: SidebarProps) {
  const { isMobile, setOpenMobile } = useAnimatedSidebar();
  const ThemeIcon = theme === "dark" ? Sun : Moon;
  const themeLabel = theme === "dark" ? "切换浅色主题" : "切换深色主题";

  function closeMobileSidebar() {
    if (isMobile) setOpenMobile(false);
  }

  return (
    <AnimatedSidebar ariaLabel="Orbit 工作台" collapsible="offcanvas"
      className="orbit-sidebar min-h-0 w-full" panelClassName="h-full bg-background">
      <AnimatedSidebarContent className="flex-row gap-0 overflow-hidden">
        <nav aria-label="工作台导航" className="orbit-sidebar-nav flex shrink-0 flex-col items-center overflow-y-auto border-r border-border">
          <Tooltip content="新聊天" side="right">
            <Button variant="ghost" size="icon" aria-label="新聊天" disabled={newChatDisabled}
              onClick={() => { onNewChat(); closeMobileSidebar(); }}>
              <SquarePen aria-hidden="true" />
            </Button>
          </Tooltip>
          {destinations.map(({ view, label, icon: Icon }) => (
            <Tooltip key={view} content={label} side="right">
              <Button variant="ghost" size="icon" aria-label={label}
                aria-current={current === view ? "page" : undefined}
                onClick={() => { onNavigate(view); closeMobileSidebar(); }}>
                <Icon aria-hidden="true" />
              </Button>
            </Tooltip>
          ))}
          <div className="orbit-sidebar-nav-footer mt-auto flex flex-col" role="group" aria-label="外观与设置">
            <Tooltip content={themeLabel} side="right">
              <Button variant="ghost" size="icon" aria-label={themeLabel} onClick={onThemeToggle}>
                <ThemeIcon aria-hidden="true" />
              </Button>
            </Tooltip>
            <Tooltip content="设置" side="right">
              <Button variant="ghost" size="icon" aria-label="设置"
                aria-current={current === "settings" ? "page" : undefined}
                onClick={() => { onSettings(); closeMobileSidebar(); }}>
                <Settings aria-hidden="true" />
              </Button>
            </Tooltip>
          </div>
        </nav>
        <div className="flex min-w-0 flex-1 flex-col px-2 py-4">
          <WorkspaceSessionTree groups={sessionGroups} activeId={activeSessionId} onSelect={id => {
            onSelectSession(id);
            closeMobileSidebar();
          }} />
          {onMoreSessions ? <Button variant="ghost" size="sm" onClick={onMoreSessions}>更多主会话</Button> : null}
        </div>
      </AnimatedSidebarContent>
      <WorkspaceSidebarResize />
    </AnimatedSidebar>
  );
}
