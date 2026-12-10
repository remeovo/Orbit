import { useEffect, useState } from "react";
import type { AgentSpace, AgentSpaceNavigation } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "../../api/client";
import { getErrorMessage } from "../../lib/errors/error-factory";

const route = "/api/local-agent-spaces";

/** Loads the workbench directory and updates associations after the BFF saves them. */
export function useSpaceNavigation() {
  const [spaces, setSpaces] = useState<AgentSpace[]>([]);
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string>();

  async function load(signal?: AbortSignal) {
    try {
      const { data } = await requestJson<{ data: AgentSpaceNavigation }>(route, { signal });
      if (signal?.aborted) return;
      setSpaces(data.spaces);
      setAssignments(Object.fromEntries(data.conversations.map(({ sessionId, workspaceId }) => [sessionId, workspaceId])));
      setError(undefined);
      setReady(true);
    } catch (error) {
      if (!signal?.aborted) setError(getErrorMessage(error));
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, []);

  function assign(sessionId: string, workspaceId: string) {
    setAssignments(current => ({ ...current, [sessionId]: workspaceId }));
  }

  async function create(name: string) {
    const { data } = await requestJson<{ data: AgentSpace }>(route, jsonRequest("POST", { name }));
    setSpaces(current => [...current, data].sort((a, b) => a.name.localeCompare(b.name)));
    return data;
  }

  async function move(sessionId: string, workspaceId: string | null) {
    const { data } = await requestJson<{ data: { sessionId: string; workspaceId: string | null } }>(
      `${route}/conversations/${encodeURIComponent(sessionId)}`, jsonRequest("PATCH", { workspaceId }),
    );
    if (data.workspaceId) assign(data.sessionId, data.workspaceId);
    else forget(data.sessionId);
  }

  function forget(sessionId: string) {
    setAssignments(current => {
      const next = { ...current };
      delete next[sessionId];
      return next;
    });
  }

  return { spaces, assignments, ready, error, load, create, move, assign, forget };
}
