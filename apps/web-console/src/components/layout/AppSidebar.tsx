import { workspaceNavigationMessages as messages } from "../../features/settings/lib/workspace-messages";
import { useMessages } from "../../components/beui/lib/i18n";
import { Bot, Boxes, FlaskConical, House, Moon, Search, Settings, SquarePen, Sun, Workflow } from "lucide-react";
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
  { view: "chat", label: "home", icon: House },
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
  const t = useMessages("workspaceNavigation", messages);
  const { isMobile, setOpenMobile } = useAnimatedSidebar();
  const ThemeIcon = theme === "dark" ? Sun : Moon;
  const themeLabel = t(theme === "dark" ? "light" : "dark");

  function closeMobileSidebar() {
    if (isMobile) setOpenMobile(false);
  }

  return (
    <AnimatedSidebar ariaLabel={t("workspace")} collapsible="offcanvas"
      className="orbit-sidebar min-h-0 w-full" panelClassName="orbit-sidebar-panel h-full">
      <AnimatedSidebarContent className="flex-row gap-0 overflow-hidden">
        <nav aria-label={t("navigation")} className="orbit-sidebar-nav flex shrink-0 flex-col items-center overflow-y-auto border-r">
          {destinations.map(({ view, label: key, icon: Icon }) => {
            const label = key === "home" ? t(key) : key;
            return (
              <Tooltip key={view} content={label} side="right">
                <Button variant="ghost" size="icon" aria-label={label}
                  aria-current={current === view ? "page" : undefined}
                  onClick={() => { onNavigate(view); closeMobileSidebar(); }}>
                  <Icon aria-hidden="true" />
                </Button>
              </Tooltip>
            );
          })}
          <div className="orbit-sidebar-nav-footer mt-auto flex flex-col" role="group" aria-label={t("appearance")}>
            <Tooltip content={themeLabel} side="right">
              <Button variant="ghost" size="icon" aria-label={themeLabel} onClick={onThemeToggle}>
                <ThemeIcon aria-hidden="true" />
              </Button>
            </Tooltip>
            <Tooltip content={t("settings")} side="right">
              <Button variant="ghost" size="icon" aria-label={t("settings")}
                aria-current={current === "settings" ? "page" : undefined}
                onClick={() => { onSettings(); closeMobileSidebar(); }}>
                <Settings aria-hidden="true" />
              </Button>
            </Tooltip>
          </div>
        </nav>
        <div className="orbit-sidebar-directory flex min-w-0 flex-1 flex-col px-2 py-4">
          <Button type="button" variant="ghost" size="sm" className="orbit-sidebar-new-chat mb-2 justify-start px-2" aria-label={t("newChat")}
            disabled={newChatDisabled} onClick={() => { onNewChat(); closeMobileSidebar(); }}>
            <SquarePen size={15} aria-hidden="true" />{t("newChat")}
          </Button>
          <Button type="button" variant="ghost" size="sm" className="mb-2 justify-start gap-2 px-2" aria-haspopup="dialog" aria-label="快速查找"
            aria-keyshortcuts="Meta+Shift+K Control+Shift+K" onClick={onSearch}>
            <Search size={15} aria-hidden="true" /><span className="min-w-0 flex-1 truncate text-left">快速查找</span>
            <kbd className="shrink-0 text-xs font-normal text-muted-foreground" aria-hidden="true">{searchShortcut}</kbd>
          </Button>
          <SpaceConversationTree {...spaceTree} activeId={activeSessionId} locked={newChatDisabled}
            onSelect={id => { onSelectSession(id); closeMobileSidebar(); }}
            onNewChat={id => { spaceTree.onNewChat(id); closeMobileSidebar(); }} />
          {onMoreSessions ? <Button variant="ghost" size="sm" onClick={onMoreSessions}>{t("moreChats")}</Button> : null}
        </div>
      </AnimatedSidebarContent>
      <WorkspaceSidebarResize label={t("resize")} />
    </AnimatedSidebar>
  );
}
