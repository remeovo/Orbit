import type { SessionSummary } from "../../../api/index";
import type { SidebarResource } from "../../../components/beui/components/agents/ai-sidebar";
import { formatTime, sessionTimestamp } from "./chat-format";
import { sessionDisplayTitle, type SessionMetadataMap } from "./session-metadata";

/** 将现有会话按 Agent 归组，保留历史列表顺序与本地显示名称。 */
export function groupSessionResources(sessions: SessionSummary[], metadata: SessionMetadataMap, switchingLocked: boolean) {
  const groups = new Map<string, SidebarResource & { children: SidebarResource[] }>();
  for (const session of sessions) {
    const key = session.agent ? `agent:${session.agent.id}` : "orbit";
    let group = groups.get(key);
    if (!group) {
      group = { id: `history:${key}`, kind: "project", label: session.agent?.name || "Orbit", children: [] };
      groups.set(key, group);
    }
    const time = sessionTimestamp(session);
    const date = time ? formatTime(time) : "";
    group.children.push({
      id: session.id,
      kind: "file",
      label: [sessionDisplayTitle(session, metadata), date].filter(Boolean).join(" · "),
      disabled: switchingLocked,
    });
  }
  return [...groups.values()];
}
