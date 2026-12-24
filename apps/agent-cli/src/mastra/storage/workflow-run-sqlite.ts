import { createClient, type Client } from "@libsql/client";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readLegacyWorkflowRuns } from "./legacy-workflow-runs.js";
import type { MastraRuntimePaths } from "./paths.js";
import type { StoredMastraWorkflowRun, WorkflowInterruptDecisionReceipt } from "./workflow-run-repository.js";

const unfinished = "status IN ('queued', 'running', 'waiting')";
const schema = `CREATE TABLE IF NOT EXISTS orbit_workflow_runs (
  id TEXT PRIMARY KEY NOT NULL,
  status TEXT NOT NULL,
  issuer TEXT,
  tenant_id TEXT,
  retain_until INTEGER,
  decision_expires INTEGER,
  record TEXT NOT NULL,
  decision TEXT
);
CREATE INDEX IF NOT EXISTS orbit_workflow_runs_unfinished ON orbit_workflow_runs (issuer, tenant_id, status) WHERE ${unfinished};
CREATE INDEX IF NOT EXISTS orbit_workflow_runs_interrupted ON orbit_workflow_runs (id) WHERE issuer IS NOT NULL AND status IN ('running', 'queued');
CREATE INDEX IF NOT EXISTS orbit_workflow_runs_retention ON orbit_workflow_runs (retain_until) WHERE retain_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS orbit_workflow_runs_decision_expiry ON orbit_workflow_runs (decision_expires) WHERE decision_expires IS NOT NULL;
CREATE TABLE IF NOT EXISTS orbit_workflow_run_migrations (version INTEGER PRIMARY KEY);`;

/** 按运行 ID 读写记录，审批回执单独存放以便按过期时间清理。 */
export class WorkflowRunSqlite {
  private static readonly writes = new Map<string, Promise<unknown>>();
  private readonly memory: Client | undefined;
  private readonly key: string;
  private ready?: Promise<void>;
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly paths: MastraRuntimePaths, persistenceEnabled: boolean) {
    this.memory = persistenceEnabled ? undefined : createClient({ url: ":memory:" });
    this.key = pathToFileURL(paths.workflowRunsDatabasePath).href;
  }

  private initialize(): Promise<void> {
    this.ready ??= this.serialize(async () => {
      if (!this.memory) await mkdir(this.paths.root, { recursive: true });
      await this.connect(async (db) => {
        await db.executeMultiple(schema);
        if (this.memory || (await db.execute("SELECT 1 FROM orbit_workflow_run_migrations WHERE version = 1")).rows.length) return;
        // 标记与记录一同提交。中断或格式错误后回滚，下次仍可以用原始文件重试。
        await this.transaction(db, async () => {
          if ((await db.execute("SELECT 1 FROM orbit_workflow_run_migrations WHERE version = 1")).rows.length) return;
          for await (const record of readLegacyWorkflowRuns(join(this.paths.mappingsRoot, "workflow-runs.json"))) {
            await this.put(db, record, true);
          }
          await db.execute("INSERT INTO orbit_workflow_run_migrations VALUES (1)");
        });
      });
    }).catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }

  /** 内存连接也串行读取，避免读到本连接上尚未提交的内容。 */
  async read<T>(operation: (db: Client) => Promise<T>): Promise<T> {
    await this.initialize();
    return this.memory ? this.serialize(() => this.connect(operation)) : this.connect(operation);
  }

  async write<T>(operation: (db: Client) => Promise<T>): Promise<T> {
    await this.initialize();
    return this.serialize(() => this.connect((db) => this.transaction(db, operation)));
  }

  async get(db: Client, runId: string, now?: number): Promise<StoredMastraWorkflowRun | null> {
    const { rows: [row] } = await db.execute(
      `SELECT record, decision, decision_expires FROM orbit_workflow_runs WHERE id = ?${now === undefined ? "" : " AND (retain_until IS NULL OR retain_until > ?)"}`,
      now === undefined ? [runId] : [runId, now],
    );
    if (!row) return null;
    const record = JSON.parse(String(row.record)) as StoredMastraWorkflowRun;
    if (row.decision !== null && (now === undefined || Number(row.decision_expires) > now)) {
      record.interruptDecision = JSON.parse(String(row.decision)) as WorkflowInterruptDecisionReceipt;
    }
    return record;
  }

  async put(db: Client, record: StoredMastraWorkflowRun, importing = false): Promise<void> {
    const { interruptDecision, ...payload } = record;
    await db.execute(`INSERT INTO orbit_workflow_runs (id, status, issuer, tenant_id, retain_until, decision_expires, record, decision)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ${importing ? "" : `ON CONFLICT(id) DO UPDATE SET status = excluded.status, retain_until = excluded.retain_until,
        decision_expires = excluded.decision_expires, record = excluded.record, decision = excluded.decision`}`, [
      record.snapshot.id, record.snapshot.status, record.tenant?.issuer ?? null, record.tenant?.tenantId ?? null,
      record.retentionExpiresAt ?? null, interruptDecision?.expiresAt ?? null,
      JSON.stringify(payload), interruptDecision ? JSON.stringify(interruptDecision) : null,
    ]);
  }

  async countUnfinished(db: Client, tenant?: StoredMastraWorkflowRun["tenant"]): Promise<number> {
    const { rows: [row] } = await db.execute(
      `SELECT count(*) AS count FROM orbit_workflow_runs WHERE ${unfinished}${tenant ? " AND issuer = ? AND tenant_id = ?" : ""}`,
      tenant ? [tenant.issuer, tenant.tenantId] : [],
    );
    return Number(row?.count);
  }

  private async transaction<T>(db: Client, operation: (db: Client) => Promise<T>): Promise<T> {
    await db.execute("BEGIN IMMEDIATE");
    try {
      const result = await operation(db);
      await db.execute("COMMIT");
      return result;
    } catch (error) {
      await db.execute("ROLLBACK");
      throw error;
    }
  }

  private async connect<T>(operation: (db: Client) => Promise<T>): Promise<T> {
    const db = this.memory ?? createClient({ url: this.key, timeout: 5_000 });
    try { return await operation(db); }
    finally { if (!this.memory) db.close(); }
  }

  private async serialize<T>(operation: () => Promise<T>): Promise<T> {
    // libSQL 本地连接会同步等待写锁，同进程写入先在 JS 排队。
    const previous = this.memory ? this.pending : WorkflowRunSqlite.writes.get(this.key);
    const current = (previous ?? Promise.resolve()).catch(() => undefined).then(operation);
    if (this.memory) this.pending = current;
    else WorkflowRunSqlite.writes.set(this.key, current);
    try { return await current; }
    finally {
      if (this.memory && this.pending === current) this.pending = Promise.resolve();
      if (WorkflowRunSqlite.writes.get(this.key) === current) WorkflowRunSqlite.writes.delete(this.key);
    }
  }
}
