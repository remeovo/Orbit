import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import { assertWorkflowOutputBudget, isWorkflowOutputLimitError, WORKFLOW_OUTPUT_LIMITS, WorkflowOutputLimitError } from "@orbit/workflow-core";
import path from "node:path";
import type {
  AgentRuntimeEvent,
  RuntimeEventBase,
  WorkflowRuntimeEvent,
} from "@orbit/runtime-contracts";
import { isLocalPersistenceEnabled } from "../../config/runtime-config.js";
import { resolveMastraRuntimePaths } from "./paths.js";

type EventWithoutEnvelope<T> = T extends RuntimeEventBase ? Omit<T, keyof RuntimeEventBase> : never;

export type AgentRuntimeEventInput = EventWithoutEnvelope<AgentRuntimeEvent>;
export type WorkflowRuntimeEventInput = EventWithoutEnvelope<WorkflowRuntimeEvent>;

type RuntimeEventDomain = "agent" | "workflow";
type RuntimeJournalEvent = AgentRuntimeEvent | WorkflowRuntimeEvent;

const persistentRunCacheLimit = 32;
const persistentByteCacheLimit = 8 * 1024 * 1024;

type JournalState = {
  loaded: boolean;
  events: RuntimeJournalEvent[];
  pending: Promise<void>;
  users: number;
  bytes: number;
  exhausted: boolean;
};

function journalKey(domain: RuntimeEventDomain, runId: string): string {
  return `${domain}:${runId}`;
}

function fileName(runId: string): string {
  return `${createHash("sha256").update(runId).digest("hex")}.jsonl`;
}

/** Agent/Workflow 共用基础设施、按领域和 run 分文件保存的产品事件 journal。 */
export class OrbitRuntimeEventJournal {
  private readonly paths;
  private readonly persistenceEnabled: boolean;
  private readonly states = new Map<string, JournalState>();
  // 超限到提交失败终态之间保留运行 ID，事件缓存的淘汰不能重新开放写入。
  private readonly pendingWorkflowFailures = new Set<string>();
  private readonly subscribers = new Map<string, Set<(event: RuntimeJournalEvent) => void>>();

  constructor(options: { root?: string; persistenceEnabled?: boolean } = {}) {
    this.paths = resolveMastraRuntimePaths(options.root);
    this.persistenceEnabled = options.persistenceEnabled ?? isLocalPersistenceEnabled();
  }

  appendAgent(runId: string, input: AgentRuntimeEventInput): Promise<AgentRuntimeEvent> {
    return this.append("agent", runId, input) as Promise<AgentRuntimeEvent>;
  }

  appendWorkflow(runId: string, input: WorkflowRuntimeEventInput): Promise<WorkflowRuntimeEvent> {
    return this.append("workflow", runId, input) as Promise<WorkflowRuntimeEvent>;
  }

  async listAgent(runId: string, sinceId = 0): Promise<AgentRuntimeEvent[]> {
    return await this.list("agent", runId, sinceId) as AgentRuntimeEvent[];
  }

  async listWorkflow(runId: string, sinceId = 0): Promise<WorkflowRuntimeEvent[]> {
    return await this.list("workflow", runId, sinceId) as WorkflowRuntimeEvent[];
  }

  subscribeAgent(runId: string, listener: (event: AgentRuntimeEvent) => void): () => void {
    return this.subscribe("agent", runId, listener as (event: RuntimeJournalEvent) => void);
  }

  subscribeWorkflow(runId: string, listener: (event: WorkflowRuntimeEvent) => void): () => void {
    return this.subscribe("workflow", runId, listener as (event: RuntimeJournalEvent) => void);
  }

  /** 删除达到 retention 的 Workflow 产品事件和内存订阅状态。 */
  async removeWorkflow(runId: string): Promise<void> {
    await this.withState("workflow", runId, async (state) => {
      if (this.persistenceEnabled) await rm(this.filePath("workflow", runId), { force: true });
      this.subscribers.delete(journalKey("workflow", runId));
      this.pendingWorkflowFailures.delete(runId);
      state.loaded = false;
      state.events = [];
      state.bytes = 0;
      state.exhausted = false;
    });
  }

  private async append(
    domain: RuntimeEventDomain,
    runId: string,
    input: AgentRuntimeEventInput | WorkflowRuntimeEventInput,
  ): Promise<RuntimeJournalEvent> {
    return this.withState(domain, runId, async (state) => {
      await this.load(domain, runId, state);
      const event = {
        ...input,
        id: (state.events.at(-1)?.id ?? 0) + 1,
        runId,
        at: Date.now(),
      } as RuntimeJournalEvent;
      let bytes = 0;
      if (domain === "workflow") {
        const terminalFailure = event.type === "run.status" && event.status === "failed" && isWorkflowOutputLimitError("error" in event ? event.error : undefined);
        const last = state.events.at(-1);
        if (terminalFailure && last?.type === "run.status" && last.status === "failed" && isWorkflowOutputLimitError("error" in last ? last.error : undefined)) {
          return last;
        }
        try {
          bytes = assertWorkflowOutputBudget(event, terminalFailure ? 1_024 : WORKFLOW_OUTPUT_LIMITS.eventBytes) + 1;
          // 为固定的资源失败终态保留一个事件；恢复和并发 append 共用串行计数。
          if (!terminalFailure && (state.exhausted || this.pendingWorkflowFailures.has(runId) || state.bytes + bytes > WORKFLOW_OUTPUT_LIMITS.journalBytes
            || state.events.length >= WORKFLOW_OUTPUT_LIMITS.journalEvents)) throw new WorkflowOutputLimitError();
        } catch (error) {
          if (isWorkflowOutputLimitError(error) && !state.exhausted) this.pendingWorkflowFailures.add(runId);
          throw error;
        }
      }
      if (this.persistenceEnabled) {
        const filePath = this.filePath(domain, runId);
        await mkdir(path.dirname(filePath), { recursive: true });
        const line = `${JSON.stringify(event)}\n`;
        await appendFile(filePath, line, "utf8");
        if (domain === "agent") bytes = Buffer.byteLength(line, "utf8");
      }
      state.events.push(event);
      state.bytes += bytes;
      if (domain === "workflow" && event.type === "run.status" && event.status === "failed" && isWorkflowOutputLimitError("error" in event ? event.error : undefined)) {
        state.exhausted = true;
        this.pendingWorkflowFailures.delete(runId);
      }
      for (const subscriber of this.subscribers.get(journalKey(domain, runId)) ?? []) subscriber(event);
      return event;
    });
  }

  private async list(domain: RuntimeEventDomain, runId: string, sinceId: number): Promise<RuntimeJournalEvent[]> {
    return this.withState(domain, runId, async (state) => {
      await this.load(domain, runId, state);
      return state.events.filter((event) => event.id > sinceId).map((event) => structuredClone(event));
    });
  }

  private subscribe(
    domain: RuntimeEventDomain,
    runId: string,
    listener: (event: RuntimeJournalEvent) => void,
  ): () => void {
    const key = journalKey(domain, runId);
    const listeners = this.subscribers.get(key) ?? new Set();
    listeners.add(listener);
    this.subscribers.set(key, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.subscribers.delete(key);
    };
  }

  private async withState<T>(domain: RuntimeEventDomain, runId: string, run: (state: JournalState) => Promise<T>): Promise<T> {
    const key = journalKey(domain, runId);
    const state = this.states.get(key) ?? { loaded: false, events: [], pending: Promise.resolve(), users: 0, bytes: 0, exhausted: false };
    this.states.set(key, state);
    // 读取、写入与清理复用同一条队列，防止淘汰后重新分配正在写入的事件 ID。
    state.users++;
    const operation = state.pending.then(() => run(state));
    state.pending = operation.then(() => undefined, () => undefined);
    try { return await operation; }
    finally {
      if (--state.users === 0) {
        this.states.delete(key);
        if (state.loaded && (!this.persistenceEnabled || state.bytes <= persistentByteCacheLimit)) this.states.set(key, state);
        if (this.persistenceEnabled) this.trimCache();
      }
    }
  }

  private trimCache(): void {
    let entries = 0;
    let bytes = 0;
    for (const state of this.states.values()) {
      if (state.users > 0) continue;
      entries++;
      bytes += state.bytes;
    }
    for (const [key, state] of this.states) {
      if (entries <= persistentRunCacheLimit && bytes <= persistentByteCacheLimit) break;
      if (state.users > 0) continue;
      this.states.delete(key);
      entries--;
      bytes -= state.bytes;
    }
  }

  private async load(domain: RuntimeEventDomain, runId: string, state: JournalState): Promise<void> {
    if (state.loaded) return;
    if (!this.persistenceEnabled) { state.loaded = true; return; }
    const filePath = this.filePath(domain, runId);
    const size = await stat(filePath).then((info) => info.size, (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return 0;
      throw error;
    });
    if (domain === "workflow" && size > WORKFLOW_OUTPUT_LIMITS.journalBytes + 1_025) throw new WorkflowOutputLimitError();
    const raw = size === 0 ? "" : await readFile(filePath, "utf8");
    state.events = raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as RuntimeJournalEvent);
    state.bytes = Buffer.byteLength(raw, "utf8");
    state.exhausted = state.events.some((event) => event.type === "run.status" && event.status === "failed" && isWorkflowOutputLimitError("error" in event ? event.error : undefined));
    if (domain === "workflow" && state.events.length > WORKFLOW_OUTPUT_LIMITS.journalEvents + 1) throw new WorkflowOutputLimitError();
    state.loaded = true;
  }

  private filePath(domain: RuntimeEventDomain, runId: string): string {
    return path.join(this.paths.eventsRoot, domain, fileName(runId));
  }
}
