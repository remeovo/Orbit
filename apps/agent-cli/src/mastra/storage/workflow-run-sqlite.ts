import type { Client } from "@libsql/client";
import { join } from "node:path";
import { RuntimeHistorySqlite } from "./runtime-history-sqlite.js";
import { readLegacyRunRecords } from "./legacy-run-records.js";
import type { MastraRuntimePaths } from "./paths.js";
import type { StoredMastraWorkflowRun, WorkflowInterruptDecisionReceipt } from "./workflow-run-repository.js";

function isWorkflowRecord(key: string, value: unknown): value is StoredMastraWorkflowRun {
  const record = value as StoredMastraWorkflowRun | undefined;
  return record?.snapshot?.id === key && !!record.ir && typeof record.nativeRunId === "string"
    && typeof record.runtimeWorkflowId === "string";
}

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
CREATE INDEX IF NOT EXISTS orbit_workflow_runs_local_interrupted ON orbit_workflow_runs (id) WHERE issuer IS NULL AND status IN ('running', 'queued');
CREATE INDEX IF NOT EXISTS orbit_workflow_runs_retention ON orbit_workflow_runs (retain_until) WHERE retain_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS orbit_workflow_runs_decision_expiry ON orbit_workflow_runs (decision_expires) WHERE decision_expires IS NOT NULL;
CREATE TABLE IF NOT EXISTS orbit_workflow_run_migrations (version INTEGER PRIMARY KEY);`;

/** 按运行 ID 读写记录，审批回执单独存放以便按过期时间清理。 */
export class WorkflowRunSqlite {
  private readonly storage: RuntimeHistorySqlite;

  constructor(paths: MastraRuntimePaths, persistenceEnabled: boolean) {
    this.storage = new RuntimeHistorySqlite(paths.workflowRunsDatabasePath, persistenceEnabled, schema, async db => {
      if ((await db.execute("SELECT 1 FROM orbit_workflow_run_migrations WHERE version = 1")).rows.length) return;
      for await (const record of readLegacyRunRecords(
        join(paths.mappingsRoot, "workflow-runs.json"), "旧版 Workflow 运行历史的格式无效。", isWorkflowRecord,
      )) {
        await this.put(db, record, true);
      }
      await db.execute("INSERT INTO orbit_workflow_run_migrations VALUES (1)");
    });
  }

  read<T>(operation: (db: Client) => Promise<T>): Promise<T> {
    return this.storage.read(operation);
  }

  write<T>(operation: (db: Client) => Promise<T>): Promise<T> {
    return this.storage.write(operation);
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
}
