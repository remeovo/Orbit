import { PanelLeft } from "lucide-react";
import { AnimatedSidebarTrigger } from "../beui/components/motion/animated-sidebar";

/** 在当前工作区标题旁切换 BeUI 侧栏。 */
export function WorkspaceSidebarTrigger() {
  return (
    <AnimatedSidebarTrigger className="-ml-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
      <PanelLeft aria-hidden="true" className="size-4" />
    </AnimatedSidebarTrigger>
  );
}
