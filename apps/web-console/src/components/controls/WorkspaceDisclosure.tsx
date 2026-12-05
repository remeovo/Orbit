import type { ReactNode } from "react";
import { Collapsible, CollapsibleContent, CollapsibleIndicator, CollapsibleTrigger } from "../beui/components/motion/collapsible";

/** 使用 BeUI 展开长表单分区，收起时保留输入内容。 */
export function WorkspaceDisclosure({ label, children, className, defaultOpen }: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  defaultOpen?: boolean;
}) {
  return (
    <Collapsible className={`workspace-disclosure ${className ?? ""}`} defaultOpen={defaultOpen}>
      <CollapsibleTrigger className="workspace-disclosure-trigger">
        {label}
        <CollapsibleIndicator />
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}
