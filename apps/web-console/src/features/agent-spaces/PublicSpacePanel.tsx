import { Globe2, MessageSquare, SquarePen, X } from "lucide-react";
import type { SidebarResource } from "../../components/beui/components/agents/ai-sidebar";
import { Button } from "../../components/beui/components/motion/button/base";

/** Quick access to the current account's unassigned conversations. */
export function PublicSpacePanel({ conversations, activeId, locked, error, onRetry, onClose, onNewChat, onOpenChat }: {
  conversations?: SidebarResource[];
  error?: string;
  onRetry: () => void;
  activeId: string | null;
  locked: boolean;
  onClose: () => void;
  onNewChat: () => void;
  onOpenChat: (id: string) => void;
}) {
  return <aside id="orbit-public-space" className="orbit-public-space" aria-labelledby="orbit-public-space-title"
    onKeyDown={event => { if (event.key === "Escape") onClose(); }}>
    <header className="flex items-center gap-2 border-b border-border px-4 py-3">
      <Globe2 className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <h2 id="orbit-public-space-title" className="flex-1 text-sm font-semibold">公共空间</h2>
      <Button variant="ghost" size="icon" className="size-8" aria-label="关闭公共空间" onClick={onClose}>
        <X className="size-4" aria-hidden="true" />
      </Button>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <Button variant="outline" size="sm" className="w-full justify-start rounded-lg" disabled={locked} onClick={onNewChat}>
        <SquarePen className="size-4" aria-hidden="true" />新建无工作区对话
      </Button>
      <h3 className="mb-2 mt-5 text-xs font-medium text-muted-foreground">未归入工作区的对话</h3>
      {error ? <><p role="alert" className="text-sm text-muted-foreground">{error}</p>
        <Button variant="ghost" size="sm" onClick={onRetry}>重试</Button></>
        : !conversations ? <p role="status" className="text-sm text-muted-foreground">正在读取对话…</p>
        : conversations.length ? <ul className="space-y-1">
        {conversations.map(({ id, label }) => <li key={id}>
          <Button variant="ghost" size="sm" className="w-full min-w-0 justify-start rounded-lg px-2 aria-[current=true]:bg-muted"
            aria-current={id === activeId ? true : undefined} title={label} disabled={locked} onClick={() => onOpenChat(id)}>
            <MessageSquare className="size-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{label}</span>
          </Button>
        </li>)}
      </ul> : <p className="py-2 text-sm text-muted-foreground">还没有未归属的对话</p>}
    </div>
  </aside>;
}
