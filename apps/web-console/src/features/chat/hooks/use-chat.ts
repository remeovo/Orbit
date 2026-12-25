import { getErrorMessage, createAppError } from "../../../lib/errors/error-factory";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  createSession,
  deleteSession,
  fetchHealth,
  fetchSession,
  fetchSessions,
  sendSessionMessageStream,
  type AgentProfile,
  type AgentRuntimeContext,
  type HealthStatus,
  type SessionDetail,
  type SessionSummary,
} from "../../../api/index";
import { shouldReloadSessionFromAgentEvent, subscribeToChatUpdates } from "../lib/chat-stream-state";
import { sessionResource } from "../lib/session-resources";
import { readChatNavigation, saveChatNavigation } from "../lib/chat-navigation-storage";
import { resolveActiveSessionId } from "../lib/session-selection";
import {
  isSessionHidden,
  readSessionMetadata,
  toggleSessionPinned,
  writeSessionMetadata,
} from "../lib/session-metadata";
import {
  sortSessionsByRecent,
  sortSessionsForSidebar,
} from "../lib/chat-format";
import type { LoadState, StreamState } from "../../../app/types";

/** 管理聊天会话、流式消息和运行时连接。 */
export function useChat(
  onOpen: () => void,
  setError: (error: string | null) => void,
  draftWorkspaceId?: string,
) {
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsReady, setSessionsReady] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(() =>
    readChatNavigation("activeSession", value => typeof value === "string" ? value : null) ?? null,
  );
  const [activeSession, setActiveSession] = useState<SessionDetail | null>(
    null,
  );
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [streamState, setStreamState] = useState<StreamState>("connecting");
  const [sessionMetadata, setSessionMetadata] = useState(() =>
    typeof window === "undefined"
      ? {}
      : readSessionMetadata(window.localStorage),
  );
  const activeSessionIdRef = useRef(activeSessionId);
  const streamingSessionIdRef = useRef<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const detailRequest = useRef<{ controller: AbortController; showLoading: boolean } | null>(null);
  const [notice, setNotice] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const activeSummary = sessions.find(
    (session) => session.id === activeSessionId,
  );
  const visibleSessions = useMemo(
    () =>
      sortSessionsForSidebar(sessions, sessionMetadata).filter(
        (session) => !isSessionHidden(session.id, sessionMetadata),
      ),
    [sessions, sessionMetadata],
  );
  const isBusy = loadState === "sending" || activeSummary?.busy === true;
  const draftKey = activeSessionId ? `session:${activeSessionId}` : `workspace:${draftWorkspaceId ?? ""}`;
  const draft = drafts[draftKey] ?? "";
  const sessionSwitchLocked = loadState === "sending" || (loadState === "loading" && request.current !== null);

  function setDraft(value: string) {
    setDrafts(current => ({ ...current, [draftKey]: value }));
  }

  function runtimeContextFromAgent(
    agent: AgentProfile | null,
  ): AgentRuntimeContext | null {
    return agent
      ? {
          id: agent.id,
          name: agent.name,
          skills: agent.skills,
        }
      : null;
  }

  async function refreshHealth(): Promise<void> {
    try {
      setHealth(await fetchHealth());
    } catch (err) {
      setHealth({
        ok: false,
        connected: false,
        bffStatus: "error",
        agentStatus: "unavailable",
      });
      setError(getErrorMessage(err));
    }
  }

  async function refreshSessions(signal?: AbortSignal): Promise<void> {
    const next = await fetchSessions(signal);
    if (signal?.aborted) return;
    setSessions(sortSessionsByRecent(next));
    setSessionsReady(true);
  }

  async function loadSession(
    sessionId: string,
    options: { silent?: boolean } = {},
  ): Promise<void> {
    const showLoading = !options.silent || detailRequest.current?.showLoading === true;
    detailRequest.current?.controller.abort();
    const controller = new AbortController();
    detailRequest.current = { controller, showLoading };
    if (showLoading) setLoadState("loading");
    try {
      const detail = await fetchSession(sessionId, controller.signal);
      if (controller.signal.aborted) return;
      setActiveSession(detail);
      setError(null);
    } catch (err) {
      if (!controller.signal.aborted) setError(getErrorMessage(err));
    } finally {
      if (detailRequest.current?.controller === controller) {
        detailRequest.current = null;
        if (showLoading) setLoadState("idle");
      }
    }
  }

  function changeActiveSession(id: string | null) {
    detailRequest.current?.controller.abort();
    detailRequest.current = null;
    activeSessionIdRef.current = id;
    setActiveSessionId(id);
    setActiveSession(null);
    setLoadState("idle");
  }

  function selectSession(id: string) {
    if (request.current) return;
    if (activeSessionIdRef.current === id) { onOpen(); return; }
    changeActiveSession(id);
    setNotice("");
    onOpen();
  }

  function startNewChat() {
    if (request.current) return;
    changeActiveSession(null);
    setNotice("");
    setError(null);
    onOpen();
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  function pinSession(id: string) {
    const next = toggleSessionPinned(sessionMetadata, id);
    writeSessionMetadata(window.localStorage, next);
    setSessionMetadata(next);
  }

  async function removeSession(id: string) {
    await deleteSession(id);
    if (activeSessionIdRef.current === id) startNewChat();
    setSessions(current => current.filter(session => session.id !== id));
    setDrafts(current => {
      const next = { ...current };
      delete next[`session:${id}`];
      return next;
    });
  }

  async function sendDraft(agent: AgentProfile | null = null, workspace?: { id: string; onCreated: (id: string) => void }): Promise<void> {
    if (!draft.trim() || isBusy || loadState === "loading" || request.current ||
        (activeSessionId && activeSession?.id !== activeSessionId)) return;

    // 正在返回的后台刷新不能覆盖本地流式回复。
    detailRequest.current?.controller.abort();
    detailRequest.current = null;
    const message = draft.trim();
    const controller = new AbortController();
    request.current = controller;
    let targetSession = activeSession;

    if (!targetSession) {
      setLoadState("loading");
      try {
        const session = workspace ? await createSession(null, workspace.id) : await createSession(runtimeContextFromAgent(agent));
        workspace?.onCreated(session.id);
        if (controller.signal.aborted) return;
        targetSession = { ...session, messages: [] };
        streamingSessionIdRef.current = session.id;
        activeSessionIdRef.current = session.id;
        setSessions(current => [session, ...current.filter(item => item.id !== session.id)]);
        setActiveSessionId(session.id);
        setActiveSession(targetSession);
      } catch (err) {
        if (!controller.signal.aborted) setError(getErrorMessage(err));
        return;
      } finally {
        if (!targetSession) {
          request.current = null;
          if (!controller.signal.aborted) setLoadState("idle");
        }
      }
    }

    const targetSessionId = targetSession.id;
    setNotice("");
    setDraft("");
    setLoadState("sending");
    streamingSessionIdRef.current = targetSessionId;
    setActiveSession((session) =>
      session
        ? {
            ...session,
            messages: [
              ...session.messages,
              { role: "user", content: message },
              { role: "assistant", content: "", name: "streaming" },
            ],
          }
        : session,
    );
    try {
      await sendSessionMessageStream(
        targetSessionId,
        message,
        (event) => {
          if (controller.signal.aborted || activeSessionIdRef.current !== targetSessionId) return;
          if (event.type === "message.delta") {
            const delta = event.data.delta ?? "";
            if (!delta) {
              return;
            }
            setActiveSession((session) =>
              session
                ? {
                    ...session,
                    messages: session.messages.map((item, index) =>
                      index === session.messages.length - 1 &&
                      item.role === "assistant"
                        ? {
                            role: "assistant",
                            content: `${item.content ?? ""}${delta}`,
                          }
                        : item,
                    ),
                  }
                : session,
            );
          }
          if (event.type === "message.done" && event.data.assistant) {
            const assistant = event.data.assistant;
            setActiveSession((session) =>
              session
                ? {
                    ...session,
                    messages: session.messages.map((item, index) =>
                      index === session.messages.length - 1 &&
                      item.role === "assistant"
                        ? { role: "assistant", content: assistant }
                        : item,
                    ),
                  }
                : session,
            );
          }
          if (event.type === "message.error") {
            throw createAppError(event.data);
          }
        },
        targetSession.agent ?? null,
        controller.signal,
      );
      if (!controller.signal.aborted) await loadSession(targetSessionId, { silent: true });
      setError(null);
    } catch (err) {
      if (controller.signal.aborted) {
        setNotice("已停止生成，已接收的内容保留在当前页面。");setError(null);
      } else {
        // 失败的空占位不能伪装成仍在等待的回复，保留输入以便用户重试。
        setActiveSession(session => session?.id === targetSessionId ? { ...session, messages: session.messages.filter(item => !(item.role === "assistant" && item.name === "streaming" && !item.content?.trim())) } : session);
        setDrafts(current => ({ ...current, [`session:${targetSessionId}`]: message }));
        setError(getErrorMessage(err));
      }
    } finally {
      request.current = null;
      void refreshSessions().catch(err => setError(getErrorMessage(err)));
      if (streamingSessionIdRef.current === targetSessionId) {
        streamingSessionIdRef.current = null;
      }
      setLoadState("idle");
    }
  }

  async function handleSend(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    await sendDraft();
  }

  useEffect(() => () => {
    request.current?.abort();
    detailRequest.current?.controller.abort();
    detailRequest.current = null;
  }, []);

  useEffect(() => {
    saveChatNavigation("activeSession", activeSessionId);
  }, [activeSessionId]);

  useEffect(() => {
    setStreamState("connecting");
    try {
      return subscribeToChatUpdates({
        setStreamState,
        refreshSessions: signal => refreshSessions(signal).catch(err => {
          if (!signal.aborted) setError(getErrorMessage(err));
        }),
        getSessionToReload: event => {
          const activeId = activeSessionIdRef.current;
          return shouldReloadSessionFromAgentEvent(event, {
            activeSessionId: activeId, streamingSessionId: streamingSessionIdRef.current,
          }) ? activeId : null;
        },
        reloadSession: async id => {
          if (activeSessionIdRef.current === id && streamingSessionIdRef.current !== id) {
            await loadSession(id, { silent: true });
          }
        },
      });
    } catch {
      setStreamState("disconnected");
      return undefined;
    }
  }, []);

  useEffect(() => {
    if (activeSessionId && activeSessionIdRef.current === activeSessionId && streamingSessionIdRef.current !== activeSessionId) {
      void loadSession(activeSessionId);
    }
  }, [activeSessionId]);

  useEffect(() => {
    if (!sessionsReady || !activeSessionId || request.current) {
      return;
    }
    const nextActiveSessionId = resolveActiveSessionId(
      activeSessionId,
      visibleSessions,
    );
    if (nextActiveSessionId === activeSessionId) {
      return;
    }
    changeActiveSession(nextActiveSessionId);
  }, [activeSessionId, visibleSessions, sessionsReady]);

  useEffect(() => {
    function handleGlobalKeyDown(event: KeyboardEvent): void {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && !event.defaultPrevented && event.key.toLowerCase() === "k") {
        event.preventDefault();
        textareaRef.current?.focus();
      }
    }
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  return {
    health,
    sessions,
    visibleSessions,
    activeSession,
    activeSessionId,
    draft,
    setDraft,
    loadState,
    setLoadState,
    streamState,
    isBusy,
    sessionSwitchLocked,
    sessionItems: visibleSessions.map(session => sessionResource(session, sessionMetadata, sessionSwitchLocked)),
    sending: loadState === "sending",
    sendDraft,
    textareaRef,
    refreshHealth,
    refreshSessions,
    startNewChat,
    selectSession,
    pinSession,
    sessionMetadata,
    removeSession,
    notice,
    stop: () => request.current?.abort(),
    handleSend,
  };
}
