import { describe, expect, it } from "vitest";
import { shouldReloadSessionFromAgentEvent } from "./chat-stream-state";

const completed = { type: "chat.completed", id: "1", data: { payload: { session: { id: "s1" } } } };
const ready = { type: "bridge.ready", id: null, data: {} };

describe("chat stream state helpers", () => {
  it("does not reload detail while the active session is locally streaming", () => {
    const input = { activeSessionId: "s1", streamingSessionId: "s1" };
    expect(shouldReloadSessionFromAgentEvent(completed, input)).toBe(false);
    expect(shouldReloadSessionFromAgentEvent(ready, input)).toBe(false);
  });

  it("reloads detail for the affected active session and reconciles after reconnecting", () => {
    const input = { activeSessionId: "s2", streamingSessionId: null };
    expect(shouldReloadSessionFromAgentEvent(completed, input)).toBe(false);
    expect(shouldReloadSessionFromAgentEvent(completed, { ...input, activeSessionId: "s1" })).toBe(true);
    expect(shouldReloadSessionFromAgentEvent(ready, input)).toBe(true);
    expect(shouldReloadSessionFromAgentEvent(ready, { ...input, activeSessionId: null })).toBe(false);
  });
});
