import type { Client } from "@libsql/client";
import { join } from "node:path";
import { RuntimeHistorySqlite } from "./runtime-history-sqlite.js";
import { RuntimePortError, type AgentRunResult, type AgentRunSnapshot } from "@orbit/runtime-contracts";
import { isLocalPersistenceEnabled } from "../../config/runtime-config.js";
import { readLegacyRunRecords } from "./legacy-run-records.js";
import { resolveMastraRuntimePaths } from "./paths.js";

type StoredAgentRun = AgentRunSnapshot | AgentRunResult;

const schema = "CREATE TABLE IF NOT EXISTS orbit_agent_runs (id TEXT PRIMARY KEY NOT NULL, record TEXT NOT NULL)";

function isAgentRun(key: string, value: unknown): value is StoredAgentRun {
  const record = value as StoredAgentRun | undefined;
  return record?.id === key && typeof record.status === "string" && record.binding?.backend === "mastra";
}

function isTerminal(status: AgentRunSnapshot["status"]): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled";
}

function assertIdentity(current: AgentRunSnapshot, next: AgentRunSnapshot): void {
  if (
    current.sessionId !== next.sessionId ||
    current.resourceId !== next.resourceId ||
    current.threadId !== next.threadId ||
    current.binding.backend !== next.binding.backend ||
    current.binding.adapterVersion !== next.binding.adapterVersion ||
    current.binding.nativeRunId !== next.binding.nativeRunId
  ) {
    throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", `Agent run ${next.id} 的运行绑定不可变。`);
  }
}

/** 持久化 Mastra Agent 产品快照，支持 run query 与终态不可逆。 */
export class MastraAgentRunRepository {
  private readonly storage: RuntimeHistorySqlite;

  constructor(options: { root?: string; persistenceEnabled?: boolean } = {}) {
    const paths = resolveMastraRuntimePaths(options.root);
    this.storage = new RuntimeHistorySqlite(
      join(paths.root, "agent-runs.sqlite"), options.persistenceEnabled ?? isLocalPersistenceEnabled(), schema, async db => {
        if ((await db.execute("PRAGMA user_version")).rows[0]?.user_version === 1) return;
        const legacy = join(paths.mappingsRoot, "agent-runs.json");
        for await (const record of readLegacyRunRecords(legacy, "旧版 Agent 运行历史的格式无效。", isAgentRun)) {
          await db.execute("INSERT INTO orbit_agent_runs VALUES (?, ?)", [record.id, JSON.stringify(record)]);
        }
        await db.execute("PRAGMA user_version = 1");
      },
    );
  }

  async create(snapshot: AgentRunSnapshot): Promise<AgentRunSnapshot> {
    return this.write(snapshot, false);
  }

  async finish(result: AgentRunResult): Promise<AgentRunResult> {
    return await this.write(result, true) as AgentRunResult;
  }

  async get(runId: string): Promise<StoredAgentRun | null> {
    return this.storage.read(db => this.read(db, runId));
  }

  private async read(db: Client, id: string): Promise<StoredAgentRun | null> {
    const { rows: [row] } = await db.execute("SELECT record FROM orbit_agent_runs WHERE id = ?", [id]);
    return row ? JSON.parse(String(row.record)) as StoredAgentRun : null;
  }

  private async write(next: StoredAgentRun, finishing: boolean): Promise<StoredAgentRun> {
    return this.storage.write(async db => {
      const current = await this.read(db, next.id);
      if (current) {
        assertIdentity(current, next);
        if (!finishing || isTerminal(current.status)) return current;
      }
      await db.execute("INSERT INTO orbit_agent_runs VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record = excluded.record",
        [next.id, JSON.stringify(next)]);
      return next;
    });
  }
}
