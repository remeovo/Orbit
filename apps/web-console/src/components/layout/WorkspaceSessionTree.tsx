import { AISidebar, type SidebarResource } from "../beui/components/agents/ai-sidebar";
import { AnimatedSidebarGroup, AnimatedSidebarGroupContent, AnimatedSidebarGroupLabel } from "../beui/components/motion/animated-sidebar";

/** 展示按 Agent 归组的会话，选中会话后在工作台打开。 */
export function WorkspaceSessionTree({ groups, activeId, onSelect }: {
  groups: SidebarResource[];
  activeId: string | null;
  onSelect: (id: string) => void;
}) {
  const defaultGroup = groups.find(group => group.children?.some(session => session.id === activeId)) ?? groups[0];

  return (
    <AnimatedSidebarGroup className="min-h-0 flex-1 px-1 py-0">
      <AnimatedSidebarGroupLabel className="mb-1 h-8 px-2 text-xs font-medium normal-case tracking-normal">
        历史会话
      </AnimatedSidebarGroupLabel>
      <AnimatedSidebarGroupContent className="relative min-h-0 flex-1 overflow-hidden">
        <div className="h-full overflow-y-auto overscroll-contain pb-8 [overflow-anchor:none] [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {groups.length ? (
            <AISidebar
              ariaLabel="历史会话"
              items={groups}
              readOnly
              activeId={activeId}
              defaultExpandedIds={defaultGroup ? [defaultGroup.id] : []}
              onActiveChange={onSelect}
            />
          ) : <p className="px-2 text-xs text-muted-foreground">还没有会话</p>}
        </div>
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-8 bg-gradient-to-t from-background via-background/80 to-transparent" />
      </AnimatedSidebarGroupContent>
    </AnimatedSidebarGroup>
  );
}
