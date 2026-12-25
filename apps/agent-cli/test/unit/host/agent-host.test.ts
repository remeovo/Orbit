import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentHost } from "../../../src/host/agent-host.js";
import { createAgentSessionRecord } from "../../../src/service-api/sessions.js";
import { SessionStore } from "../../../src/service-api/session-store.js";
import { runWithServiceTenant } from "@orbit/service-auth";
let tempDir = "";

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    tempDir = "";
  }
});

describe("host/agent-host", () => {
  it("租户上下文不能读取或覆盖本机旧聊天缓存，即使已知会话 ID", async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "agent-host-tenant-"));
    const store = new SessionStore(path.join(tempDir, ".sessions")); const host = new AgentHost(store);
    const session = await host.createSession();
    await runWithServiceTenant({ issuer: "https://id.example", tenantId: "alpha", subject: "alice" }, async () => {
      await expect(host.getSession(session.id)).rejects.toMatchObject({ code: "SESSION_SCOPE_REQUIRED" });
      expect(() => host.listSessionSummaries()).toThrowError(expect.objectContaining({ code: "SESSION_SCOPE_REQUIRED" }));
      expect(() => host.createSessionSync()).toThrowError(expect.objectContaining({ code: "SESSION_SCOPE_REQUIRED" }));
      await expect(store.load(session.id)).rejects.toMatchObject({ code: "SESSION_SCOPE_REQUIRED" });
      await expect(store.save(session)).rejects.toMatchObject({ code: "SESSION_SCOPE_REQUIRED" });
      await expect(store.delete(session.id)).rejects.toMatchObject({ code: "SESSION_SCOPE_REQUIRED" });
    });
    expect(await host.getSession(session.id)).not.toBeNull();
  });
  it("持久化压缩后的 Memory 指向，但不将运行锁恢复成永久 busy", async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "agent-host-compact-"));
    const store = new SessionStore(path.join(tempDir, ".sessions"));
    const host = new AgentHost(store);
    const session = host.createSessionSync();
    session.memoryBinding = {
      ownerId: "owner",
      resourceId: "resource",
      threadId: "compacted-thread",
      metadata: {},
    };
    await host.acquireSession(session.id);
    await host.persistSession(session);
    expect((await host.getSession(session.id))?.busy).toBe(true);
    const restored = new AgentHost(store);
    await restored.initialize();
    expect(await restored.getSession(session.id)).toMatchObject({
      busy: false,
      memoryBinding: { threadId: "compacted-thread" },
    });
  });

  it("按旧会话的标题搜索，不读取正文，候选结果有上限", async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "agent-host-search-"));
    const store = new SessionStore(tempDir);
    const old = createAgentSessionRecord("old", 1);
    old.history.push({ role: "user", content: "周报" });
    old.agent = { id: "writer", name: "周报助手", skills: [] };
    const other = createAgentSessionRecord("body-only", 2);
    other.history.push({ role: "user", content: "例会" }, { role: "assistant", content: "周报" });
    await store.save(old);
    await store.save(other);
    const host = new AgentHost(store);
    await host.initialize();
    const load = vi.spyOn(store, "load");
    for (let index = 0; index < 60; index++) {
      host.createSessionWithId(`recent-${index}`).history.push({ role: "user", content: `周报 ${index}` });
    }
    const results = host.searchSessionTitles({ query: "周报", kind: "session" });
    expect(results.items).toHaveLength(20);
    expect(results.hasMore).toBe(true);
    expect(results.items[0]).toEqual({ kind: "session", id: "old", title: "周报", updatedAt: 1, agentName: "周报助手" });
    expect(host.searchSessionTitles({ query: "周报", kind: "session", targetId: "old" }).items).toEqual([results.items[0]]);
    expect(host.searchSessionTitles({ query: "周报", kind: "session", targetId: "body-only" }).items).toEqual([]);
    expect(load).not.toHaveBeenCalled();
  });

  it("loads persisted sessions on initialize", async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "agent-host-test-"));
    const sessionStore = new SessionStore(path.join(tempDir, ".sessions"));
    const session = createAgentSessionRecord("session_1", 1000);
    session.history.push({ role: "user", content: "restore me" });
    await sessionStore.save(session);

    const host = new AgentHost(sessionStore);
    await host.initialize();

    expect(host.listSessionSummaries().map((item) => item.id)).toEqual(["session_1"]);
    expect((await host.getSession("session_1"))?.history).toEqual([
      { role: "user", content: "restore me" },
    ]);
  });

  it("按需读取已恢复或刚保存的会话，读取结束后仍从磁盘获取正文", async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "agent-host-lazy-"));
    const store = new SessionStore(tempDir);
    const original = createAgentSessionRecord("cold", 1000);
    original.history.push({ role: "user", content: "原始标题" }, { role: "assistant", content: "历史内容".repeat(40_000) });
    await store.save(original);
    const host = new AgentHost(store);
    await host.initialize();
    const load = vi.spyOn(store, "load");
    expect(host.listSessionSummaries()).toMatchObject([{ id: original.id, title: "原始标题", messageCount: 2 }]);
    expect(load).not.toHaveBeenCalled();

    const signal = new AbortController().signal;
    const restored = await host.getSession(original.id, signal);
    expect(restored?.history).toEqual(original.history);
    expect(load.mock.calls).toEqual([[original.id, signal]]);
    expect(await host.getSession(original.id)).not.toBe(restored);

    const recent = await host.createSession();
    load.mockClear();
    expect(await host.getSession(recent.id)).toMatchObject({ id: recent.id, history: [] });
    expect(load.mock.calls).toEqual([[recent.id, undefined]]);
  });

  it("加载冷会话时拒绝重入和删除，写失败后保留正文直到保存成功", async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "agent-host-lock-"));
    const store = new SessionStore(tempDir);
    const original = createAgentSessionRecord("retry", 1000);
    await store.save(original);
    const host = new AgentHost(store);
    await host.initialize();
    const gate = Promise.withResolvers<void>();
    const loadRecord = store.load.bind(store);
    const load = vi.spyOn(store, "load");
    // 用原方法的实现等候磁盘读取，锁必须先于本次 await 获得。
    load.mockImplementationOnce(async id => { await gate.promise; return loadRecord(id); });
    const pending = host.acquireSession(original.id);
    await expect(host.acquireSession(original.id)).resolves.toBe("busy");
    await expect(host.deleteSession(original.id)).resolves.toBe("busy");
    gate.resolve();
    const active = await pending;
    if (!active || active === "busy") throw new Error("会话未被加载");
    active.history.push({ role: "user", content: "待保存" });
    vi.spyOn(store, "save").mockRejectedValueOnce(new Error("disk unavailable"));
    await expect(host.persistSession(active)).rejects.toThrow("disk unavailable");
    host.releaseSession(active);
    expect(await host.getSession(original.id)).toBe(active);

    await host.persistSession(active);
    expect(await host.getSession(original.id)).not.toBe(active);
    expect(await host.getSession(original.id)).toMatchObject({ history: active.history });
    const beforeDelete = load.mock.calls.length;
    await expect(host.deleteSession(original.id)).resolves.toBe("deleted");
    expect(await host.getSession(original.id)).toBeNull();
    expect(host.listSessionSummaries()).toEqual([]);
    expect(load.mock.calls).toHaveLength(beforeDelete);
  });

  it("persists created sessions through the backing store", async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "agent-host-test-"));
    const sessionStore = new SessionStore(path.join(tempDir, ".sessions"));
    const host = new AgentHost(sessionStore);
    await host.initialize();

    const session = await host.createSession();
    const restored = await sessionStore.load(session.id);

    expect(restored).not.toBeNull();
    expect(restored?.id).toBe(session.id);
    expect(host.listSessionSummaries().map((item) => item.id)).toEqual([session.id]);
  });

  it("owns a shared session-created event stream with monotonic ids", async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "agent-host-test-"));
    const host = new AgentHost(new SessionStore(path.join(tempDir, ".sessions")));
    await host.initialize();

    const seen: Array<{ id: number; type: string; sessionId: string }> = [];
    const unsubscribe = host.subscribeEvents((event) => {
      seen.push({
        id: event.id,
        type: event.type,
        sessionId: String((event.payload.session as { id?: unknown } | undefined)?.id ?? ""),
      });
    });

    const first = host.createSessionSync();
    const second = host.createSessionSync();
    unsubscribe();

    expect(seen).toEqual([
      { id: 0, type: "session.created", sessionId: first.id },
      { id: 1, type: "session.created", sessionId: second.id },
    ]);
  });

  it("replays buffered host events after a cursor and trims to the configured limit", async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "agent-host-test-"));
    const host = new AgentHost(new SessionStore(path.join(tempDir, ".sessions")), {
      eventBufferLimit: 2,
    });
    await host.initialize();

    const first = host.createSessionSync();
    const second = host.createSessionSync();
    const third = host.createSessionSync();

    expect(host.listEventsSince(null).map((event) => event.id)).toEqual([1, 2]);
    expect(host.listEventsSince(1).map((event) => event.id)).toEqual([2]);
    expect(host.eventWindow()).toEqual({
      oldestEventId: 1,
      latestEventId: 2,
      bufferedEventCount: 2,
    });
    expect(
      host
        .listEventsSince(null)
        .map((event) => String((event.payload.session as { id?: unknown } | undefined)?.id ?? "")),
    ).toEqual([second.id, third.id]);
    expect(
      host
        .listEventsSince(0)
        .map((event) => String((event.payload.session as { id?: unknown } | undefined)?.id ?? "")),
    ).toEqual([second.id, third.id]);
    expect(first.id).not.toBe(second.id);
  });

  it("按字节限制回放窗口，同时给在线订阅者发送完整正文", () => {
    const host = new AgentHost(undefined, { eventBufferLimit: 128, eventBufferBytes: 1024 });
    const live = vi.fn();
    host.subscribeEvents(live);
    const first = host.emitEvent("chat.started", { message: "甲".repeat(200) });
    const second = host.emitEvent("chat.completed", { assistant: "乙".repeat(200) });
    expect(host.listEventsSince()).toEqual([second]);
    expect(live.mock.calls.flat()).toEqual([first, second]);

    const oversized = host.emitEvent("chat.completed", { assistant: "丙".repeat(500) });
    expect(live).toHaveBeenLastCalledWith(oversized);
    expect(host.listEventsSince()).toEqual([]);
    expect(host.eventWindow()).toEqual({ oldestEventId: null, latestEventId: oversized.id, bufferedEventCount: 0 });
    const next = host.emitEvent("session.created", { session: { id: "next" } });
    expect(host.listEventsSince(oversized.id)).toEqual([next]);
  });

});
