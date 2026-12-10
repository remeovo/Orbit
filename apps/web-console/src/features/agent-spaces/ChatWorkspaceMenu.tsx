import { ChevronsUpDown, Folder, Globe2 } from "lucide-react";
import type { AgentSpace } from "@orbit/runtime-contracts";
import { Button } from "../../components/beui/components/motion/button/base";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "../../components/beui/components/motion/dropdown-menu";

/** Selects where the next conversation will be saved. */
export function ChatWorkspaceMenu({ workspaces, workspaceId, workspaceName, disabled, onChange }: {
  workspaces: AgentSpace[];
  workspaceId?: string;
  workspaceName?: string;
  disabled: boolean;
  onChange?: (id: string | undefined) => void;
}) {
  const ScopeIcon = workspaceName ? Folder : Globe2;
  return <DropdownMenu>
    <DropdownMenuTrigger disabled={disabled}>
      <Button variant="ghost" size="sm" disabled={disabled} aria-label="当前工作区" title={workspaceName ?? "无工作区"}
        className="w-fit min-w-0 max-w-44 shrink justify-start gap-1.5 rounded-lg px-2 font-normal">
        <ScopeIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{workspaceName ?? "无工作区"}</span>
        <ChevronsUpDown className="size-3 shrink-0 opacity-60" aria-hidden="true" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" sideOffset={6} className="min-w-44 max-w-64">
      <DropdownMenuRadioGroup value={workspaceId ?? "none"} onValueChange={id => onChange?.(id === "none" ? undefined : id)}>
        <DropdownMenuRadioItem value="none" closeOnSelect><Globe2 aria-hidden="true" />无工作区</DropdownMenuRadioItem>
        {workspaces.map(space => <DropdownMenuRadioItem key={space.id} value={space.id} closeOnSelect>
          <Folder aria-hidden="true" /><span className="truncate">{space.name}</span>
        </DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}
