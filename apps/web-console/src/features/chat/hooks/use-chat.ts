import { getErrorMessage, createAppError } from "../../../lib/errors/error-factory";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  createAgentEventStream,
  createSession,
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
import { shouldReloadSessionFromAgentEvent } from "../lib/chat-stream-state";
import { resolveActiveSessionId } from "../lib/session-selection";
import { groupSessionResources } from "../lib/session-resources";
import {
  isSessionHidden,
  readSessionMetadata,
} from "../lib/session-metadata";
import {
  sortSessionsByRecent,
  sortSessionsForSidebar,
} from "../lib/chat-format";
import type { LoadState, StreamState } from "../../../app/types";

/** 管理聊天会话、流式消息和运行时连接。 */
export function useChat(
  activeAgent: AgentProfile | null,
  onOpen: () => void,
  setError: (error: string | null) => void,
) {
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<SessionDetail | null>(
    null,
  );
  const [sessionDrafts, setSessionDrafts] = useState<Record<string, string>>({});
  const [isCreatingSession, setIsCreatingSession] = useState(false);
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [streamState, setStreamState] = useState<StreamState>("connecting");
  const [sessionMetadata] = useState(() =>
    typeof window === "undefined"
      ? {}
      : readSessionMetadata(window.localStorage),
  );
  const activeSelection = useRef<{ id: string | null }>({ id: null });
  const creatingSessionRef = useRef(false);
  const streamingSessionIdRef = useRef<string | null>(null);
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
  const draft = activeSessionId ? sessionDrafts[activeSessionId] ?? "" : "";
  const canSend = Boolean(activeSession && draft.trim() && !isBusy && !isCreatingSession);
  const sessionSwitchLocked = loadState === "sending" || isCreatingSession;
  const sessionGroups = useMemo(
    () => groupSessionResources(visibleSessions, sessionMetadata, sessionSwitchLocked),
    [visibleSessions, sessionMetadata, sessionSwitchLocked],
  );

  function setDraft(value: string): void {
    if (activeSessionId) setSessionDrafts((drafts) => ({ ...drafts, [activeSessionId]: value }));
  }

  function activateSession(id: string | null, detail: SessionDetail | null = null): void {
    if (activeSelection.current.id === id) return;
    activeSelection.current = { id };
    setActiveSessionId(id);
    setActiveSession(detail);
  }

  function selectSession(id: string): void {
    if (creatingSessionRef.current || streamingSessionIdRef.current) return;
    activateSession(id);
    onOpen();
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

  async function refreshSessions(selectFirst = false): Promise<void> {
    const next = sortSessionsByRecent(await fetchSessions());
    setSessions(next);
    const nextVisibleSessions = sortSessionsForSidebar(
      next,
      sessionMetadata,
    ).filter((session) => !isSessionHidden(session.id, sessionMetadata));
    const nextActiveSessionId = resolveActiveSessionId(
      activeSelection.current.id,
      nextVisibleSessions,
    );
    if (selectFirst && !activeSelection.current.id && nextActiveSessionId) {
      activateSession(nextActiveSessionId);
    }
  }

  async function loadSession(
    sessionId: string,
    options: { silent?: boolean } = {},
  ): Promise<void> {
    const selection = activeSelection.current;
    if (selection.id !== sessionId) return;
    if (!options.silent) {
      setLoadState("loading");
    }
    try {
      const detail = await fetchSession(sessionId);
      // A response from a previous selection must not replace the open conversation.
      if (activeSelection.current !== selection) return;
      setActiveSession(detail);
      setError(null);
    } catch (err) {
      if (activeSelection.current === selection) setError(getErrorMessage(err));
    } finally {
      if (!options.silent && activeSelection.current === selection) {
        setLoadState("idle");
      }
    }
  }

  async function handleCreateSession(): Promise<void> {
    if (creatingSessionRef.current || streamingSessionIdRef.current) return;
    creatingSessionRef.current = true;
    setIsCreatingSession(true);
    onOpen();
    setLoadState("loading");
    try {
      const session = await createSession(runtimeContextFromAgent(activeAgent));
      await refreshSessions();
      activateSession(session.id, { ...session, messages: [] });
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      creatingSessionRef.current = false;
      setIsCreatingSession(false);
      setLoadState("idle");
    }
  }

  async function sendDraft(): Promise<void> {
    if (!canSend || !activeSession || streamingSessionIdRef.current || creatingSessionRef.current) {
      return;
    }
    const message = draft.trim();
    const targetSessionId = activeSession.id;
    setDraft("");
    setLoadState("sending");
    streamingSessionIdRef.current = targetSessionId;
    setActiveSession((session) =>
      session?.id === targetSessionId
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
          if (event.type === "message.delta") {
            const delta = event.data.delta ?? "";
            if (!delta) {
              return;
            }
            setActiveSession((session) =>
              session?.id === targetSessionId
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
              session?.id === targetSessionId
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
        activeSession.agent,
      );
      await Promise.all([refreshSessions(), loadSession(targetSessionId)]);
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      if (streamingSessionIdRef.current === targetSessionId) {
        streamingSessionIdRef.current = null;
      }
      setLoadState("idle");
    }
  }

  function handleComposerKeyDown(
    event: React.KeyboardEvent<HTMLTextAreaElement>,
  ): void {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void sendDraft();
      return;
    }
    if (event.key === "Escape") {
      event.currentTarget.blur();
    }
  }

  useEffect(() => {
    setStreamState("connecting");
    try {
      const stream = createAgentEventStream({
        onOpen: () => setStreamState("connected"),
        onError: () => setStreamState("disconnected"),
        onEvent: () => {
          void refreshSessions();
          const currentSessionId = activeSelection.current.id;
          if (
            currentSessionId && shouldReloadSessionFromAgentEvent({
              activeSessionId: currentSessionId,
              streamingSessionId: streamingSessionIdRef.current,
            })
          ) {
            void loadSession(currentSessionId, { silent: true });
          }
        },
      });
      return () => stream.close();
    } catch {
      setStreamState("disconnected");
      return undefined;
    }
  }, []);

  useEffect(() => {
    if (activeSessionId) {
      void loadSession(activeSessionId);
    }
  }, [activeSessionId]);

  useEffect(() => {
    if (!activeSessionId) {
      return;
    }
    const nextActiveSessionId = resolveActiveSessionId(
      activeSessionId,
      visibleSessions,
    );
    if (nextActiveSessionId === activeSessionId) {
      return;
    }
    activateSession(nextActiveSessionId);
  }, [activeSessionId, visibleSessions]);

  useEffect(() => {
    function handleGlobalKeyDown(event: KeyboardEvent): void {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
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
    sessionGroups,
    activeSession,
    activeSessionId,
    draft,
    setDraft,
    loadState,
    setLoadState,
    streamState,
    isBusy,
    sessionSwitchLocked,
    textareaRef,
    refreshHealth,
    refreshSessions,
    handleCreateSession,
    selectSession,
    sendDraft,
    handleComposerKeyDown,
  };
}
