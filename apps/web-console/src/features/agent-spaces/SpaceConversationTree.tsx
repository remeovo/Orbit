import { workspaceTreeMessages as messages } from "../../features/settings/lib/workspace-messages";
import { useMessages } from "../../components/beui/lib/i18n";
import { useEffect, useState } from "react";
import { ChevronRight, Folder, FolderOpen, Plus, SquarePen } from "lucide-react";
import type { SidebarResource } from "../../components/beui/components/agents/ai-sidebar";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkspaceInput } from "../../components/controls/WorkspaceInput";
import { ConversationMenu } from "./ConversationMenu";
import { getErrorMessage } from "../../lib/errors/error-factory";
import { readChatNavigation, saveChatNavigation } from "../chat/lib/chat-navigation-storage";
import type { useSpaceNavigation } from "./use-space-navigation";

export type SpaceConversationTreeProps = {
  directory: ReturnType<typeof useSpaceNavigation>;
  conversations: (SidebarResource & { pinned?: boolean; busy?: boolean })[];
  onPin: (id: string) => void;
  onMove?: (id: string, workspaceId: string | null) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  activeId: string | null;
  activeWorkspaceId?: string;
  locked: boolean;
  onSelect: (id: string) => void;
  onNewChat: (workspaceId: string) => void;
};

/** Workspace folders precede the flat list of recent unbound chats. */
export function SpaceConversationTree({ directory, conversations, activeId, activeWorkspaceId, locked, onSelect, onNewChat, onPin, onDelete, onMove = directory.move }: SpaceConversationTreeProps) {
  const t = useMessages("workspaceTree", messages);
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
    const saved = readChatNavigation("expandedWorkspaces", value =>
      Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [],
    ) ?? [];
    return Object.fromEntries([...saved, ...(activeWorkspaceId ? [activeWorkspaceId] : [])].map(id => [id, true]));
  });
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (activeWorkspaceId) setExpanded(current => ({ ...current, [activeWorkspaceId]: true }));
  }, [activeWorkspaceId, activeId]);

  useEffect(() => {
    saveChatNavigation("expandedWorkspaces", Object.keys(expanded).filter(id => expanded[id]));
  }, [expanded]);

  async function save(operation: () => Promise<unknown>) {
    setError(undefined);
    setSaving(true);
    try { await operation(); }
    catch (error) { setError(getErrorMessage(error)); }
    finally { setSaving(false); }
  }

  function renderConversation(conversation: SpaceConversationTreeProps["conversations"][number]) {
    const currentWorkspace = directory.assignments[conversation.id];
    return <li key={conversation.id} className="min-w-0">
      <div className="group flex min-w-0 items-center rounded-md hover:bg-muted/70" data-active={conversation.id === activeId}>
        <Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start px-2 group-data-[active=true]:bg-muted" title={conversation.label}
          aria-current={conversation.id === activeId ? "page" : undefined} disabled={locked || conversation.disabled || saving}
          onClick={() => onSelect(conversation.id)}>
          <span className="truncate">{conversation.label}</span>
        </Button>
        <ConversationMenu label={conversation.label} pinned={conversation.pinned === true} workspaceId={currentWorkspace}
          spaces={directory.spaces} disabled={locked || saving || conversation.busy === true} onPin={() => onPin(conversation.id)}
          onMove={workspaceId => void save(async () => {
            await onMove(conversation.id, workspaceId);
            if (workspaceId) setExpanded(current => ({ ...current, [workspaceId]: true }));
          })}
          onDelete={() => {
            if (window.confirm(t("confirmDelete", { name: conversation.label }))) void save(() => onDelete(conversation.id));
          }} />
      </div>
    </li>;
  }

  if (!directory.ready) return <div className="px-2 text-sm text-muted-foreground">
    {directory.error ? <><p role="alert">{directory.error}</p><Button variant="ghost" size="sm" onClick={() => void directory.load()}>{t("retry")}</Button></>
      : <p role="status">{t("loading")}</p>}
  </div>;

  const recent = conversations.filter(conversation => !Object.hasOwn(directory.assignments, conversation.id));
  return <div className="min-h-0 flex-1 overflow-y-auto pb-4" aria-label={t("label")}>
    <div className="flex h-8 items-center justify-between px-2 text-xs font-medium text-muted-foreground">
      <h2>{t("workspaces")}</h2>
      <Button variant="ghost" size="icon" className="size-7" aria-label={t("newWorkspace")} aria-expanded={creating}
        disabled={saving} onClick={() => setCreating(value => !value)}><Plus size={15} aria-hidden="true" /></Button>
    </div>
    {creating ? <form className="flex gap-1 px-2 pb-2" onSubmit={event => {
      event.preventDefault();
      void save(async () => {
        const space = await directory.create(name.trim());
        setExpanded(current => ({ ...current, [space.id]: true }));
        setCreating(false);
        setName("");
      });
    }}>
      <WorkspaceInput autoFocus className="min-w-0 flex-1" aria-label={t("workspaceName")} placeholder={t("workspaceName")} value={name}
        required maxLength={80} disabled={saving} onChange={event => setName(event.target.value)} />
      <Button variant="outline" size="sm" type="submit" disabled={!name.trim() || saving}>{t("create")}</Button>
    </form> : null}
    {error ? <p role="alert" className="px-2 py-1 text-xs text-destructive">{error}</p> : null}
    <ul className="space-y-1">
      {directory.spaces.map(space => {
        const open = expanded[space.id] ?? false;
        const Icon = open ? FolderOpen : Folder;
        return <li key={space.id}>
          <div className="flex min-w-0 items-center">
            <Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start px-2" aria-expanded={open}
              onClick={() => setExpanded(current => ({ ...current, [space.id]: !open }))}>
              <ChevronRight size={12} className={open ? "rotate-90" : undefined} aria-hidden="true" />
              <Icon size={15} aria-hidden="true" /><span className="truncate">{space.name}</span>
            </Button>
            <Button variant="ghost" size="icon" className="size-7 shrink-0" aria-label={t("newChat", { name: space.name })} disabled={locked || saving}
              onClick={() => { setExpanded(current => ({ ...current, [space.id]: true })); onNewChat(space.id); }}>
              <SquarePen size={14} aria-hidden="true" />
            </Button>
          </div>
          {open ? <ul aria-label={t("workspaceChats", { name: space.name })} className="ml-5 border-l border-border pl-2">
            {conversations.filter(item => directory.assignments[item.id] === space.id).map(renderConversation)}
          </ul> : null}
        </li>;
      })}
    </ul>
    <h2 className="mt-4 px-2 pb-1 text-xs font-medium text-muted-foreground">{t("recent")}</h2>
    <ul aria-label={t("recentChats")}>{recent.map(renderConversation)}</ul>
    {!recent.length ? <p className="px-2 text-xs text-muted-foreground">{t("empty")}</p> : null}
  </div>;
}
