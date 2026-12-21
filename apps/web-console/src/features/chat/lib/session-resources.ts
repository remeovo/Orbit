import type { SessionSummary } from "../../../api/index";
import type { SidebarResource } from "../../../components/beui/components/agents/ai-sidebar";
import { sessionDisplayTitle, summarizeSessionTitle, type SessionMetadataMap } from "./session-metadata";

/** Shared sidebar label for a single conversation. */
export function sessionResource(session: SessionSummary, metadata: SessionMetadataMap, switchingLocked: boolean): SidebarResource & { pinned?: boolean; busy: boolean } {
  const title = session.title ? summarizeSessionTitle([{ role: "user", content: session.title }]) : null;
  return { id: session.id, kind: "file", label: sessionDisplayTitle(session, metadata, title), disabled: switchingLocked, pinned: metadata[session.id]?.pinned, busy: session.busy };
}
