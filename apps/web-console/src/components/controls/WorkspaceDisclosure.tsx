import { useEffect, useState, type ReactNode } from "react";
import { Collapsible, CollapsibleContent, CollapsibleIndicator, CollapsibleTrigger } from "../beui/components/motion/collapsible";

/** 使用 BeUI 展开长表单分区，收起时保留输入内容。 */
export function WorkspaceDisclosure({ label, children, className, triggerClassName, defaultOpen, openOnChange }: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  triggerClassName?: string;
  defaultOpen?: boolean;
  openOnChange?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen ?? openOnChange ?? false);
  useEffect(() => {
    if (openOnChange !== undefined) setOpen(openOnChange);
  }, [openOnChange]);
  return (
    <Collapsible className={`workspace-disclosure ${className ?? ""}`} open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className={`workspace-disclosure-trigger ${triggerClassName ?? ""}`}>
        {label}
        <CollapsibleIndicator />
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}
