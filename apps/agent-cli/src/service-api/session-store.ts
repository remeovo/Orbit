import { appendFile, mkdir, open, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isLocalPersistenceEnabled } from "../config/runtime-config.js";
import { buildArtifactMetadata, isExpired } from "../security/local-retention.js";
import { sanitizeAndRedactValue } from "../security/data-hygiene.js";
import type {
  AgentRuntimeContext,
  AgentSessionMemoryBinding,
  AgentSessionRecord,
} from "./sessions.js";
import { normalizeAgentRuntimeContext } from "./sessions.js";
import { assertLocalSessionAccess } from "./sessions.js";

type PersistedSessionRecord = {
  id: string;
  createdAt: number;
  updatedAt: number;
  busy: boolean;
  history: AgentSessionRecord["history"];
  rounds?: number;
  runtimeState?: { roundCounter?: number };
  agent?: AgentRuntimeContext | null;
  memoryBinding?: AgentSessionMemoryBinding;
  runtimeBinding?: AgentSessionRecord["runtimeBinding"];
};

type PersistedSessionEnvelope = {
  schemaVersion: 1;
  kind: "session";
  event?: "session.saved";
  createdAt: number;
  expiresAt: number;
  session: PersistedSessionRecord;
};

const RETRYABLE_RENAME_ERROR_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

function sessionFilename(sessionId: string): string {
  return `session_${sessionId}.json`;
}

function sessionJournalFilename(sessionId: string): string {
  return `session_${sessionId}.jsonl`;
}

function sessionIdFromFilename(fileName: string, extension: ".json" | ".jsonl"): string {
  return fileName.slice("session_".length, -extension.length);
}

function toPersistedSessionRecord(session: AgentSessionRecord): PersistedSessionRecord {
  return {
    id: session.id,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    busy: session.busy,
    history: session.history,
    rounds: session.rounds,
    agent: session.agent,
    memoryBinding: session.memoryBinding,
    runtimeBinding: session.runtimeBinding,
  };
}

function toPersistedSessionEnvelope(session: AgentSessionRecord): PersistedSessionEnvelope {
  const record = sanitizeAndRedactValue(
    toPersistedSessionRecord(session),
  ) as PersistedSessionRecord;
  const metadata = buildArtifactMetadata("session");
  return {
    schemaVersion: 1,
    kind: "session",
    event: "session.saved",
    createdAt: metadata.createdAt,
    expiresAt: metadata.expiresAt,
    session: record,
  };
}

function fromPersistedSessionRecord(input: PersistedSessionRecord): AgentSessionRecord {
  return {
    id: input.id,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    busy: input.busy,
    history: input.history,
    rounds: Number(input.rounds ?? input.runtimeState?.roundCounter ?? 0),
    agent: normalizeAgentRuntimeContext(input.agent),
    memoryBinding: input.memoryBinding,
    runtimeBinding: input.runtimeBinding ?? {
      backend: "mastra",
      adapterVersion: "mastra-agent-v1",
      runtimeVersion: "1.52.1",
      selectionReason: "mastra-only session restored",
    },
  };
}

function fromPersistedSessionEnvelope(input: PersistedSessionEnvelope): AgentSessionRecord {
  return fromPersistedSessionRecord(input.session);
}

function isPersistedSessionEnvelope(
  input: PersistedSessionRecord | PersistedSessionEnvelope,
): input is PersistedSessionEnvelope {
  return "kind" in input && input.kind === "session";
}

export class SessionStore {
  private readonly pendingWrites = new Map<string, Promise<void>>();

  constructor(private readonly root: string = path.join(process.cwd(), ".sessions")) {}

  private sessionPath(sessionId: string): string {
    return path.join(this.root, sessionFilename(sessionId));
  }

  private sessionJournalPath(sessionId: string): string {
    return path.join(this.root, sessionJournalFilename(sessionId));
  }

  private async ensureRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true });
  }

  private async replaceSessionFile(temp: string, target: string): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      await rm(target, { force: true }).catch(() => {});
      try {
        await rename(temp, target);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? "";
        if (!RETRYABLE_RENAME_ERROR_CODES.has(code) || attempt >= 4) {
          await rm(temp, { force: true }).catch(() => {});
          throw error;
        }
        await delay(25 * (attempt + 1));
      }
    }
  }

  private async appendSessionJournal(target: string, envelope: PersistedSessionEnvelope): Promise<void> {
    await appendFile(target, `${JSON.stringify(envelope)}\n`, "utf8");
  }

  private parseJournalSessionLine(raw: string): PersistedSessionEnvelope | null {
    if (!raw.trim()) {
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedSessionEnvelope>;
      if (parsed.kind !== "session" || !parsed.session) {
        return null;
      }
      return parsed as PersistedSessionEnvelope;
    } catch {
      return null;
    }
  }

  private async loadLatestJournalSession(sessionId: string): Promise<AgentSessionRecord | null> {
    const target = this.sessionJournalPath(sessionId);
    const handle = await open(target, "r").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!handle) return null;
    const parts: Buffer[] = [];
    let sawSessionRecord = false;
    try {
      const info = await handle.stat();
      let position = info.size;
      while (position > 0) {
        const size = Math.min(position, 64 * 1024);
        position -= size;
        const buffer = Buffer.allocUnsafe(size);
        const { bytesRead } = await handle.read(buffer, 0, size, position);
        let end = bytesRead;
        while (end > 0 || position === 0) {
          const newline = end > 0 ? buffer.lastIndexOf(10, end - 1) : -1;
          const part = buffer.subarray(newline + 1, end);
          if (newline === -1 && position > 0) {
            parts.push(part);
            break;
          }
          // 按字节拼完一行才解码，跨块的 UTF-8 字符和超过块大小的会话均可恢复。
          const row = parts.length ? Buffer.concat([part, ...parts.reverse()]) : part;
          parts.length = 0;
          const envelope = this.parseJournalSessionLine(row.toString("utf8"));
          if (envelope) {
            sawSessionRecord = true;
            if (!isExpired(envelope.expiresAt ?? null)) return fromPersistedSessionEnvelope(envelope);
          }
          if (newline === -1) break;
          end = newline;
        }
      }
      if (sawSessionRecord) {
        await this.enqueueWrite(sessionId, async () => {
          // 扫描期间可能有新快照追加，只有原日志仍处于同一版本时才清理。
          const current = await stat(target).catch(() => undefined);
          if (current?.ino === info.ino && current.size === info.size && current.mtimeMs === info.mtimeMs) {
            await rm(target, { force: true });
          }
        });
      }
      return null;
    } finally {
      await handle.close();
    }
  }

  private async enqueueWrite(sessionId: string, operation: () => Promise<void>): Promise<void> {
    const previous = this.pendingWrites.get(sessionId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    this.pendingWrites.set(sessionId, next);
    try {
      await next;
    } finally {
      if (this.pendingWrites.get(sessionId) === next) {
        this.pendingWrites.delete(sessionId);
      }
    }
  }

  async save(session: AgentSessionRecord): Promise<void> {
    assertLocalSessionAccess();
    if (!isLocalPersistenceEnabled()) {
      return;
    }
    await this.enqueueWrite(session.id, async () => {
      await this.ensureRoot();
      const target = this.sessionPath(session.id);
      const journal = this.sessionJournalPath(session.id);
      const temp = `${target}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
      const envelope = toPersistedSessionEnvelope(session);
      await this.appendSessionJournal(journal, envelope);
      await writeFile(temp, `${JSON.stringify(envelope, null, 2)}\n`, "utf8");
      await this.replaceSessionFile(temp, target);
    });
  }

  async load(sessionId: string): Promise<AgentSessionRecord | null> {
    assertLocalSessionAccess();
    if (!isLocalPersistenceEnabled()) {
      return null;
    }
    const journalSession = await this.loadLatestJournalSession(sessionId);
    if (journalSession) {
      return journalSession;
    }
    return this.loadSnapshot(sessionId);
  }

  private async loadSnapshot(sessionId: string): Promise<AgentSessionRecord | null> {
    const target = this.sessionPath(sessionId);
    const raw = await readFile(target, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    if (!raw.trim()) return null;
    const parsed = JSON.parse(raw) as PersistedSessionRecord | PersistedSessionEnvelope;
    if (isPersistedSessionEnvelope(parsed)) {
      if (isExpired(parsed.expiresAt ?? null)) {
        await rm(target, { force: true }).catch(() => {});
        return null;
      }
      return fromPersistedSessionEnvelope(parsed);
    }
    return fromPersistedSessionRecord(parsed);
  }

  async list(): Promise<AgentSessionRecord[]> {
    assertLocalSessionAccess();
    if (!isLocalPersistenceEnabled()) {
      return [];
    }
    await this.ensureRoot();
    const entries = await readdir(this.root, { withFileTypes: true });
    const sessions = new Map<string, AgentSessionRecord>();
    const journalFiles = entries
      .filter((entry) => entry.isFile() && /^session_.+\.jsonl$/.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
    for (const file of journalFiles) {
      const sessionId = sessionIdFromFilename(file, ".jsonl");
      const session = await this.loadLatestJournalSession(sessionId);
      if (session) {
        sessions.set(session.id, session);
      }
    }
    const files = entries
      .filter((entry) => entry.isFile() && /^session_.+\.json$/.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
    for (const file of files) {
      const sessionId = sessionIdFromFilename(file, ".json");
      if (sessions.has(sessionId)) {
        continue;
      }
      const session = await this.loadSnapshot(sessionId);
      if (session) sessions.set(session.id, session);
    }
    return [...sessions.values()];
  }

  async delete(sessionId: string): Promise<boolean> {
    assertLocalSessionAccess();
    if (!isLocalPersistenceEnabled()) {
      return false;
    }
    let deleted = false;
    await this.enqueueWrite(sessionId, async () => {
      for (const file of [this.sessionPath(sessionId), this.sessionJournalPath(sessionId)]) {
        try {
          await unlink(file);
          deleted = true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    });
    return deleted;
  }
}
