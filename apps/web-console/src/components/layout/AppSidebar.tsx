import { FlaskConical, Bot, Boxes, House, Moon, Search, Settings, SquarePen, Sun, Workflow } from "lucide-react";
import type { AppView } from "../../app/types";
import type { ThemeMode } from "../../features/settings/lib/theme";
import {
  AnimatedSidebar,
  AnimatedSidebarContent,
  useAnimatedSidebar,
} from "../beui/components/motion/animated-sidebar";
import { Button } from "../beui/components/motion/button/base";
import { Tooltip } from "../beui/components/motion/tooltip";
import { WorkspaceSidebarResize } from "./WorkspaceSidebarResize";
import { SpaceConversationTree, type SpaceConversationTreeProps } from "../../features/agent-spaces/SpaceConversationTree";

type SidebarProps = {
  current: AppView;
  theme: ThemeMode;
  newChatDisabled: boolean;
  spaceTree: Omit<SpaceConversationTreeProps, "onSelect" | "activeId" | "locked">;
  activeSessionId: string | null;
  onNavigate: (view: AppView) => void;
  onSettings: () => void;
  onThemeToggle: () => void;
  onNewChat: () => void;
  onSearch: () => void;
  searchShortcut: string;
  onSelectSession: (id: string) => void;
  onMoreSessions?: () => void;
};

const destinations = [
  { view: "chat", label: "主页", icon: House },
  { view: "agent", label: "Agent", icon: Bot },
  { view: "builder", label: "Workflow", icon: Workflow },
  { view: "skills", label: "Skills", icon: Boxes },
  { view: "evaluations", label: "评测", icon: FlaskConical },
] as const;

/** BeUI 侧栏中的图标导航与会话历史。 */
export function AppSidebar({
  current, theme, newChatDisabled, activeSessionId, spaceTree,
  onNavigate, onSettings, onThemeToggle, onNewChat, onSearch, searchShortcut, onSelectSession, onMoreSessions,
}: SidebarProps) {
  const { isMobile, setOpenMobile } = useAnimatedSidebar();
  const ThemeIcon = theme === "dark" ? Sun : Moon;
  const themeLabel = theme === "dark" ? "切换浅色主题" : "切换深色主题";

  function closeMobileSidebar() {
    if (isMobile) setOpenMobile(false);
  }

  return (
    <AnimatedSidebar ariaLabel="Orbit 工作台" collapsible="offcanvas"
      className="orbit-sidebar min-h-0 w-full" panelClassName="orbit-sidebar-panel h-full">
      <AnimatedSidebarContent className="flex-row gap-0 overflow-hidden">
        <nav aria-label="工作台导航" className="orbit-sidebar-nav flex shrink-0 flex-col items-center overflow-y-auto border-r">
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
        <div className="orbit-sidebar-directory flex min-w-0 flex-1 flex-col px-2 py-4">
          <Button type="button" variant="ghost" size="sm" className="orbit-sidebar-new-chat mb-2 justify-start px-2" aria-label="新聊天"
            disabled={newChatDisabled} onClick={() => { onNewChat(); closeMobileSidebar(); }}>
            <SquarePen size={15} aria-hidden="true" />新聊天
          </Button>
          <Button type="button" variant="ghost" size="sm" className="mb-2 justify-start gap-2 px-2" aria-haspopup="dialog" aria-label="快速查找"
            aria-keyshortcuts="Meta+Shift+K Control+Shift+K" onClick={onSearch}>
            <Search size={15} aria-hidden="true" /><span className="min-w-0 flex-1 truncate text-left">快速查找</span>
            <kbd className="shrink-0 text-xs font-normal text-muted-foreground" aria-hidden="true">{searchShortcut}</kbd>
          </Button>
          <SpaceConversationTree {...spaceTree} activeId={activeSessionId} locked={newChatDisabled}
            onSelect={id => { onSelectSession(id); closeMobileSidebar(); }}
            onNewChat={id => { spaceTree.onNewChat(id); closeMobileSidebar(); }} />
          {onMoreSessions ? <Button variant="ghost" size="sm" onClick={onMoreSessions}>更多对话</Button> : null}
        </div>
      </AnimatedSidebarContent>
      <WorkspaceSidebarResize />
    </AnimatedSidebar>
  );
}
