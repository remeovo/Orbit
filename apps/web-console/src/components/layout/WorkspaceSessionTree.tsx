import { AISidebar, type SidebarResource } from "../beui/components/agents/ai-sidebar";
import { AnimatedSidebarGroup, AnimatedSidebarGroupLabel } from "../beui/components/motion/animated-sidebar";

/** 展示按 Agent 归组的会话，选中会话后在工作台打开。 */
export function WorkspaceSessionTree({ groups, activeId, onSelect }: {
  groups: SidebarResource[];
  activeId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <AnimatedSidebarGroup className="orbit-session-group">
      <AnimatedSidebarGroupLabel className="orbit-session-label">
        历史会话
      </AnimatedSidebarGroupLabel>
      {groups.length ? (
        <div className="orbit-session-scroll">
          <AISidebar
            ariaLabel="历史会话"
            className="orbit-session-tree"
            items={groups}
            readOnly
            activeId={activeId}
            defaultExpandedIds={[groups.find(group => group.children?.some(session => session.id === activeId))?.id ?? groups[0].id]}
            onActiveChange={onSelect}
          />
        </div>
      ) : <p className="orbit-session-empty">还没有会话</p>}
    </AnimatedSidebarGroup>
  );
}
