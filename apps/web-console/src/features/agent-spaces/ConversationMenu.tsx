import { workspaceConversationMessages as messages } from "../../features/settings/lib/workspace-messages";
import { useMessages } from "../../components/beui/lib/i18n";
import { Ellipsis, FolderInput, Pin, PinOff, Trash2 } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "../../components/beui/components/motion/dropdown-menu";
import { Button } from "../../components/beui/components/motion/button/base";
import type { AgentSpace } from "@orbit/runtime-contracts";

/** Shows conversation actions beside their trigger, with destinations in a submenu. */
export function ConversationMenu({ label, pinned, workspaceId, spaces, disabled, onPin, onMove, onDelete }: {
  label: string;
  pinned: boolean;
  workspaceId?: string;
  spaces: AgentSpace[];
  disabled: boolean;
  onPin: () => void;
  onMove: (workspaceId: string | null) => void;
  onDelete: () => void;
}) {
  const t = useMessages("workspaceConversation", messages);
  const destinations = spaces.filter(space => space.id !== workspaceId);
  return <DropdownMenu>
    <DropdownMenuTrigger disabled={disabled}>
      <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0"
        aria-label={t("actions", { name: label })} disabled={disabled}><Ellipsis size={15} aria-hidden="true" /></Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" sideOffset={4}>
      <DropdownMenuItem disabled={disabled} onSelect={onPin}>
        {pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}{pinned ? t("unpin") : t("pin")}
      </DropdownMenuItem>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger disabled={disabled || (!workspaceId && !destinations.length)}>
          <FolderInput aria-hidden="true" />{t("move")}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {workspaceId ? <DropdownMenuItem disabled={disabled} onSelect={() => onMove(null)}>{t("unassigned")}</DropdownMenuItem> : null}
          {destinations.map(space => <DropdownMenuItem key={space.id} disabled={disabled} onSelect={() => onMove(space.id)}>{space.name}</DropdownMenuItem>)}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem disabled={disabled} tone="destructive" onSelect={onDelete}><Trash2 aria-hidden="true" />{t("delete")}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}
