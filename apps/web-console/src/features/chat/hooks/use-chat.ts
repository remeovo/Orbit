import { getErrorMessage, createAppError } from "../../../lib/errors/error-factory";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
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
import { groupSessionResources } from "../lib/session-resources";
import { resolveActiveSessionId } from "../lib/session-selection";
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
  onOpen: () => void,
  setError: (error: string | null) => void,
) {
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<SessionDetail | null>(
    null,
  );
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [streamState, setStreamState] = useState<StreamState>("connecting");
  const [sessionMetadata] = useState(() =>
    typeof window === "undefined"
      ? {}
      : readSessionMetadata(window.localStorage),
  );
  const activeSessionIdRef = useRef<string | null>(null);
  const streamingSessionIdRef = useRef<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const loadGeneration = useRef(0);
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
  const draftKey = activeSessionId ?? "";
  const draft = drafts[draftKey] ?? "";
  const sessionSwitchLocked = loadState === "sending" || (loadState === "loading" && request.current !== null);
  const sessionGroups = useMemo(
    () => groupSessionResources(visibleSessions, sessionMetadata, sessionSwitchLocked),
    [visibleSessions, sessionMetadata, sessionSwitchLocked],
  );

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

  async function refreshSessions(): Promise<void> {
    const next = sortSessionsByRecent(await fetchSessions());
    setSessions(next);

  }

  async function loadSession(
    sessionId: string,
    options: { silent?: boolean } = {},
  ): Promise<void> {
    if (!options.silent) {
      setLoadState("loading");
    }
    const epoch = ++loadGeneration.current;
    try {
      const detail = await fetchSession(sessionId);
      if (epoch !== loadGeneration.current || activeSessionIdRef.current !== sessionId) return;
      setActiveSession(detail);
      setError(null);
    } catch (err) {
      if (epoch === loadGeneration.current && activeSessionIdRef.current === sessionId) setError(getErrorMessage(err));
    } finally {
      if (epoch === loadGeneration.current && !options.silent) {
        setLoadState("idle");
      }
    }
  }

  function selectSession(id: string) {
    if (request.current) return;
    if (activeSessionIdRef.current === id) { onOpen(); return; }
    loadGeneration.current++;
    activeSessionIdRef.current = id;
    setActiveSessionId(id);
    setActiveSession(null);
    setNotice("");
    onOpen();
  }

  function startNewChat() {
    if (request.current) return;
    loadGeneration.current++;
    activeSessionIdRef.current = null;
    setActiveSessionId(null);
    setActiveSession(null);
    setNotice("");
    setError(null);
    setLoadState("idle");
    onOpen();
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  async function sendDraft(agent: AgentProfile | null = null): Promise<void> {
    if (!draft.trim() || isBusy || loadState === "loading" || request.current ||
        (activeSessionId && activeSession?.id !== activeSessionId)) return;

    const message = draft.trim();
    const controller = new AbortController();
    request.current = controller;
    let targetSession = activeSession;

    if (!targetSession) {
      setLoadState("loading");
      try {
        const session = await createSession(runtimeContextFromAgent(agent));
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
      await loadSession(targetSessionId, { silent: true });
      setError(null);
    } catch (err) {
      if (controller.signal.aborted) {
        setNotice("已停止生成，已接收的内容保留在当前页面。");setError(null);
      } else {
        // 失败的空占位不能伪装成仍在等待的回复，保留输入以便用户重试。
        setActiveSession(session => session?.id === targetSessionId ? { ...session, messages: session.messages.filter(item => !(item.role === "assistant" && item.name === "streaming" && !item.content?.trim())) } : session);
        setDrafts(current => ({ ...current, [targetSessionId]: message }));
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

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    setStreamState("connecting");
    try {
      const stream = createAgentEventStream({
        onOpen: () => setStreamState("connected"),
        onError: () => setStreamState("disconnected"),
        onEvent: () => {
          void refreshSessions().catch(err => setError(getErrorMessage(err)));
          const currentSessionId = activeSessionIdRef.current;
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
    if (activeSessionId && streamingSessionIdRef.current !== activeSessionId) {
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
    activeSessionIdRef.current = nextActiveSessionId;
    setActiveSessionId(nextActiveSessionId);
    setActiveSession(null);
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
    activeSession,
    activeSessionId,
    draft,
    setDraft,
    loadState,
    setLoadState,
    streamState,
    isBusy,
    sessionSwitchLocked,
    sessionGroups,
    sending: loadState === "sending",
    sendDraft,
    textareaRef,
    refreshHealth,
    refreshSessions,
    startNewChat,
    selectSession,
    notice,
    stop: () => request.current?.abort(),
    handleSend,
  };
}
