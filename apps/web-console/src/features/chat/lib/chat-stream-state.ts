import type { StreamState } from "../../../app/types";
import { asObject } from "../../../api/client";
import { createAgentEventStream, type AgentStreamEvent } from "../../../api/index";

/** 判断事件是否需要重新读取当前普通会话的正文。 */
export function shouldReloadSessionFromAgentEvent(event: AgentStreamEvent, input: {
  activeSessionId: string | null;
  streamingSessionId: string | null;
}): boolean {
  const { activeSessionId, streamingSessionId } = input;
  if (!activeSessionId || streamingSessionId === activeSessionId) return false;
  if (event.type === "bridge.ready") return true;
  const payload = asObject(asObject(event.data).payload);
  return asObject(payload.session).id === activeSessionId;
}

/** 合并全局 SSE 的刷新请求，同一批回放只保留会话 ID，不持有事件正文。 */
export function subscribeToChatUpdates(input: {
  getSessionToReload: (event: AgentStreamEvent) => string | null;
  refreshSessions: (signal: AbortSignal) => Promise<void>;
  reloadSession: (id: string) => Promise<void>;
  setStreamState: (state: StreamState) => void;
}): () => void {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refreshPending = false;
  let sessionToReload: string | null = null;

  function scheduleRefresh() {
    if (timer !== undefined || controller.signal.aborted) return;
    timer = setTimeout(async () => {
      const id = sessionToReload;
      sessionToReload = null;
      refreshPending = false;
      try {
        await Promise.all([
          input.refreshSessions(controller.signal),
          id ? input.reloadSession(id) : undefined,
        ]);
      } finally {
        timer = undefined;
        if (refreshPending) scheduleRefresh();
      }
    }, 50);
  }

  const stream = createAgentEventStream({
    onOpen: () => input.setStreamState("connected"),
    onError: () => input.setStreamState("disconnected"),
    onEvent: event => {
      sessionToReload = input.getSessionToReload(event) ?? sessionToReload;
      refreshPending = true;
      scheduleRefresh();
    },
  });
  return () => {
    clearTimeout(timer);
    controller.abort();
    stream.close();
  };
}
