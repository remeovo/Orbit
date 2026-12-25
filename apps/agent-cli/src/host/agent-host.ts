import { rankWorkbenchSearch, type WorkbenchSearchHit, type WorkbenchSearchInput } from "@orbit/runtime-contracts";
import type { AgentSessionRecord, AgentSessionSummary } from "../service-api/sessions.js";
import { createAgentSessionRecord } from "../service-api/sessions.js";
import type { AgentRuntimeContext } from "../service-api/sessions.js";
import { nowMs } from "../service-api/sessions.js";
import { sortSessionsByCreatedAt, summarizeSession } from "../service-api/sessions.js";
import { assertLocalSessionAccess } from "../service-api/sessions.js";
import { SessionStore } from "../service-api/session-store.js";
import type { AgentHostEvent } from "./events.js";
import type { AgentHostEventSubscriber } from "./events.js";

const DEFAULT_EVENT_BUFFER_LIMIT = 128;
const DEFAULT_EVENT_BUFFER_BYTES = 1024 * 1024;

export type AgentHostEventWindow = {
  oldestEventId: number | null;
  latestEventId: number | null;
  bufferedEventCount: number;
};

export class AgentHost {
  private readonly summaries = new Map<string, AgentSessionSummary>();
  // 完整记录仅用于正在修改、尚未保存或明确禁用持久化的会话。
  private readonly sessions = new Map<string, { record: AgentSessionRecord; saved: boolean }>();
  private readonly locked = new Set<string>();
  private readonly eventSubscribers = new Set<AgentHostEventSubscriber>();
  private readonly eventBuffer: { event: AgentHostEvent; bytes: number }[] = [];
  private readonly eventBufferLimit: number;
  private readonly eventBufferBytes: number;
  private bufferedBytes = 0;
  private eventCounter = 0;

  constructor(
    private readonly sessionStore: Pick<
      SessionStore,
      "listSummaries" | "load" | "save" | "delete"
    > = new SessionStore(),
    options: { eventBufferLimit?: number; eventBufferBytes?: number } = {},
  ) {
    const configuredLimit = Math.trunc(options.eventBufferLimit ?? DEFAULT_EVENT_BUFFER_LIMIT);
    this.eventBufferLimit = Number.isSafeInteger(configuredLimit) && configuredLimit > 0 ? configuredLimit : DEFAULT_EVENT_BUFFER_LIMIT;
    const bytes = options.eventBufferBytes ?? DEFAULT_EVENT_BUFFER_BYTES;
    this.eventBufferBytes = Number.isSafeInteger(bytes) && bytes > 0 ? bytes : DEFAULT_EVENT_BUFFER_BYTES;
  }

  async initialize(): Promise<void> {
    const summaries = await this.sessionStore.listSummaries();
    this.sessions.clear();
    this.summaries.clear();
    for (const summary of summaries) this.summaries.set(summary.id, summary);
  }

  /** HTTP 列表及桥接状态直接读取摘要，不加载会话正文。 */
  listSessionSummaries(): AgentSessionSummary[] {
    assertLocalSessionAccess();
    const result = new Map(this.summaries);
    for (const [id, { record }] of this.sessions) result.set(id, summarizeSession(record));
    for (const id of this.locked) {
      const summary = result.get(id);
      if (summary && !summary.busy) result.set(id, { ...summary, busy: true });
    }
    return sortSessionsByCreatedAt(result.values());
  }

  /** 搜索普通会话标题，扫描摘要并只保留有限候选项。 */
  searchSessionTitles(input: WorkbenchSearchInput) {
    assertLocalSessionAccess();
    return rankWorkbenchSearch(input, this.sessionSearchHits(input.targetId));
  }

  private *sessionSearchHits(targetId?: string): Iterable<WorkbenchSearchHit> {
    if (targetId) {
      const record = this.sessions.get(targetId)?.record;
      const summary = record ? summarizeSession(record) : this.summaries.get(targetId);
      if (summary?.title) yield { kind: "session", id: targetId, title: summary.title, updatedAt: summary.updatedAt, agentName: summary.agent?.name };
      return;
    }
    for (const { id, title, updatedAt, agent } of this.summaries.values()) {
      if (title && !this.sessions.has(id)) yield { kind: "session", id, title, updatedAt, agentName: agent?.name };
    }
    for (const { record } of this.sessions.values()) {
      const { id, title, updatedAt, agent } = summarizeSession(record);
      if (title) yield { kind: "session", id, title, updatedAt, agentName: agent?.name };
    }
  }

  /** 为兼容需要完整会话的内部调用，按顺序读取，列表不留在宿主内。 */
  async listSessions(): Promise<AgentSessionRecord[]> {
    const records: AgentSessionRecord[] = [];
    for (const { id } of this.listSessionSummaries()) {
      const record = await this.getSession(id);
      if (record) records.push(record);
    }
    return records;
  }

  /** 读取在用会话或按需从磁盘加载，不缓存详情读取结果。 */
  async getSession(sessionId: string, signal?: AbortSignal): Promise<AgentSessionRecord | null> {
    assertLocalSessionAccess();
    for (;;) {
      signal?.throwIfAborted();
      const current = this.sessions.get(sessionId);
      if (current) return current.record;
      const summary = this.summaries.get(sessionId);
      if (!summary) return null;
      const record = await this.sessionStore.load(sessionId, signal);
      signal?.throwIfAborted();
      // 读盘期间可能已经开始新回合、保存了更新或删除了会话。
      const latest = this.sessions.get(sessionId);
      if (latest) return latest.record;
      if (this.summaries.get(sessionId) !== summary) continue;
      if (record) return { ...record, busy: this.locked.has(sessionId) };
      this.summaries.delete(sessionId);
      return null;
    }
  }

  /** 在读取正文前占用会话，防止两个请求各自加载旧快照后同时修改。 */
  async acquireSession(sessionId: string): Promise<AgentSessionRecord | "busy" | null> {
    assertLocalSessionAccess();
    if (this.locked.has(sessionId)) return "busy";
    this.locked.add(sessionId);
    try {
      const record = await this.getSession(sessionId);
      if (!record) {
        this.locked.delete(sessionId);
        return null;
      }
      record.busy = true;
      if (!this.sessions.has(sessionId)) this.sessions.set(sessionId, { record, saved: true });
      return record;
    } catch (error) {
      this.locked.delete(sessionId);
      throw error;
    }
  }

  /** 释放运行锁；成功保存过的正文可以再次从磁盘读取。 */
  releaseSession(record: AgentSessionRecord): void {
    record.busy = false;
    this.locked.delete(record.id);
    if (this.sessions.get(record.id)?.saved) this.sessions.delete(record.id);
  }

  subscribeEvents(subscriber: AgentHostEventSubscriber): () => void {
    this.eventSubscribers.add(subscriber);
    return () => {
      this.eventSubscribers.delete(subscriber);
    };
  }

  listEventsSince(cursor: number | null = null): AgentHostEvent[] {
    return this.eventBuffer.filter(({ event }) => cursor === null || event.id > cursor).map(({ event }) => event);
  }

  eventWindow(): AgentHostEventWindow {
    return {
      oldestEventId: this.eventBuffer[0]?.event.id ?? null,
      latestEventId: this.eventCounter > 0 ? this.eventCounter - 1 : null,
      bufferedEventCount: this.eventBuffer.length,
    };
  }

  emitEvent(type: AgentHostEvent["type"], payload: Record<string, unknown>): AgentHostEvent {
    const event: AgentHostEvent = {
      id: this.eventCounter,
      at: nowMs(),
      type,
      payload,
    };
    this.eventCounter += 1;
    const bytes = Buffer.byteLength(JSON.stringify(event));
    while (this.eventBuffer.length && (this.eventBuffer.length >= this.eventBufferLimit || this.bufferedBytes + bytes > this.eventBufferBytes)) {
      this.bufferedBytes -= this.eventBuffer.shift()!.bytes;
    }
    // 回放只保留连续的近期事件。过大的事件实时送出，正文仍可通过会话详情查询。
    if (bytes <= this.eventBufferBytes) {
      this.eventBuffer.push({ event: structuredClone(event), bytes });
      this.bufferedBytes += bytes;
    }
    for (const subscriber of this.eventSubscribers) {
      subscriber(event);
    }
    return event;
  }

  createSessionSync(agent: AgentRuntimeContext | null = null): AgentSessionRecord {
    assertLocalSessionAccess();
    return this.createSessionWithId(undefined, agent);
  }

  /** 使用产品指定的 thread/session id 创建 session。 */
  createSessionWithId(
    sessionId: string | undefined,
    agent: AgentRuntimeContext | null = null,
  ): AgentSessionRecord {
    assertLocalSessionAccess();
    if (sessionId !== undefined && (this.sessions.has(sessionId) || this.summaries.has(sessionId))) {
      throw new Error(`session already exists: ${sessionId}`);
    }
    const session = createAgentSessionRecord(sessionId, undefined, agent);
    this.sessions.set(session.id, { record: session, saved: false });
    this.emitEvent("session.created", { session: summarizeSession(session) });
    return session;
  }

  async createSession(agent: AgentRuntimeContext | null = null): Promise<AgentSessionRecord> {
    const session = this.createSessionSync(agent);
    await this.persistSession(session);
    return session;
  }

  async persistSession(session: AgentSessionRecord): Promise<void> {
    assertLocalSessionAccess();
    const entry = { record: session, saved: false };
    this.sessions.set(session.id, entry);
    // busy 是进程内锁；持久化快照不能让会话在重启后永久占用。
    const summary = await this.sessionStore.save({ ...session, busy: false });
    if (!summary || this.sessions.get(session.id) !== entry) return;
    this.summaries.set(session.id, summary);
    entry.saved = true;
    if (!this.locked.has(session.id)) this.sessions.delete(session.id);
  }

  /** 仅凭会话索引就能删除正文文件，并与聊天和压缩互斥。 */
  async deleteSession(sessionId: string): Promise<"deleted" | "missing" | "busy"> {
    assertLocalSessionAccess();
    if (this.locked.has(sessionId)) return "busy";
    if (!this.sessions.has(sessionId) && !this.summaries.has(sessionId)) return "missing";
    this.locked.add(sessionId);
    try {
      await this.sessionStore.delete(sessionId);
      this.summaries.delete(sessionId);
      this.sessions.delete(sessionId);
      return "deleted";
    } finally {
      this.locked.delete(sessionId);
    }
  }
}
