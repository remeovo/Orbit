import { randomUUID } from "node:crypto";
import { assertWorkflowOutputBudget, WORKFLOW_OUTPUT_LIMITS } from "@orbit/workflow-core";
import { isTerminalWorkflowRunStatus, stableSerialize, type AgentVersion, type WorkflowIR, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { RuntimePortError } from "@orbit/runtime-contracts";
import type { ServiceTenantIdentity } from "@orbit/service-auth";
import { TENANT_WORKFLOW_QUOTAS, TenantQuotaError } from "@orbit/service-auth";
import { isLocalPersistenceEnabled } from "../../config/runtime-config.js";
import { retentionDaysFor } from "../../security/local-retention.js";
import { WorkflowRunSqlite } from "./workflow-run-sqlite.js";
import { resolveMastraRuntimePaths } from "./paths.js";

const DAY_MS = 24 * 60 * 60 * 1_000;
const CLEANUP_BATCH_SIZE = 128;

/** 具体 Workflow run 的最小 interrupt 幂等回执，不表达审批业务状态。 */
export type WorkflowInterruptDecisionReceipt = {
  interruptId: string;
  idempotencyKey: string;
  decisionHash: string;
  createdAt: number;
  expiresAt: number;
};

/** 外部归档请求的持久身份，成功回执保留到原运行结束。 */
export type WorkflowArchiveWrite = {
  operationId: string;
  nodeId: string;
  toolId: string;
  binding: string;
  inputHash: string;
  receipt?: string;
};

/** 恢复 Mastra Workflow run 所需的非敏感编译与运行元数据。 */
export type StoredMastraWorkflowRun = {
  snapshot: WorkflowRunSnapshot;
  nativeRunId: string;
  runtimeWorkflowId: string;
  ir: WorkflowIR;
  agentDependencies?: AgentVersion[];
  targetNodeId?: string;
  nodeInputs?: Record<string, unknown>;
  ownerId?: string;
  /** 创建时的可信组织归属，随运行持久化；缺省仅表示历史本地运行。 */
  tenant?: ServiceTenantIdentity;
  interruptDecision?: WorkflowInterruptDecisionReceipt;
  /** 最后一次被接受的恢复操作及其节点尝试，先于启动原生恢复持久化。 */
  recoveryClaim?: { id: string; nodeId: string; attempt: number };
  /** 已派发、尚无成功回执的写入，只保留本次调用的身份。 */
  pendingToolWrites?: Record<string, { nodeId: string; toolId: string }>;
  /** 本次运行已收到成功回执的 Tool 节点 ID。 */
  confirmedToolWrites?: string[];
  archiveWrite?: WorkflowArchiveWrite;
  retentionExpiresAt?: number;
};

function assertIdentity(current: StoredMastraWorkflowRun, next: StoredMastraWorkflowRun): void {
  if (
    current.snapshot.workflowId !== next.snapshot.workflowId ||
    current.snapshot.versionId !== next.snapshot.versionId ||
    current.snapshot.contentHash !== next.snapshot.contentHash ||
    current.snapshot.mode !== next.snapshot.mode ||
    current.nativeRunId !== next.nativeRunId ||
    current.runtimeWorkflowId !== next.runtimeWorkflowId ||
    current.ownerId !== next.ownerId ||
    stableSerialize(current.tenant ?? null) !== stableSerialize(next.tenant ?? null) ||
    stableSerialize(current.agentDependencies ?? []) !== stableSerialize(next.agentDependencies ?? [])
  ) {
    throw new RuntimePortError(
      "RUNTIME_TERMINAL_CONFLICT",
      `Workflow run ${next.snapshot.id} 的运行绑定不可变。`,
    );
  }
}

/** 持久化 Workflow 产品快照和 Mastra 恢复身份，保持终态不可逆。 */
export class MastraWorkflowRunRepository {
  private readonly repository: WorkflowRunSqlite;
  private readonly now: () => number;
  private readonly decisionTtlMs: number;
  private readonly terminalRetentionMs: number;

  constructor(options: {
    root?: string;
    persistenceEnabled?: boolean;
    now?: () => number;
    decisionTtlMs?: number;
    terminalRetentionMs?: number;
  } = {}) {
    const paths = resolveMastraRuntimePaths(options.root);
    this.now = options.now ?? Date.now;
    this.decisionTtlMs = options.decisionTtlMs ?? retentionDaysFor("session") * DAY_MS;
    this.terminalRetentionMs = options.terminalRetentionMs ?? retentionDaysFor("session") * DAY_MS;
    this.repository = new WorkflowRunSqlite(paths, options.persistenceEnabled ?? isLocalPersistenceEnabled());
  }

  async create(record: StoredMastraWorkflowRun): Promise<StoredMastraWorkflowRun> {
    this.assertBudget(record);
    return this.repository.write(async (db) => {
      const current = await this.repository.get(db, record.snapshot.id);
      if (current) {
        assertIdentity(current, record);
        return current;
      }
      if (!isTerminalWorkflowRunStatus(record.snapshot.status)) {
        if (await this.repository.countUnfinished(db) >= TENANT_WORKFLOW_QUOTAS.globalUnfinishedRuns) {
          throw new TenantQuotaError("WORKFLOW_CAPACITY_LIMIT");
        }
        if (record.tenant && await this.repository.countUnfinished(db, record.tenant) >= TENANT_WORKFLOW_QUOTAS.unfinishedRuns) {
          throw new TenantQuotaError("WORKFLOW_CONCURRENCY_LIMIT");
        }
      }
      await this.repository.put(db, record);
      return record;
    });
  }

  async update(record: StoredMastraWorkflowRun): Promise<StoredMastraWorkflowRun> {
    this.assertBudget(record);
    return this.repository.write(async (db) => {
      const current = await this.repository.get(db, record.snapshot.id);
      if (!current) throw new RuntimePortError("RUNTIME_NOT_FOUND", `Workflow run ${record.snapshot.id} 不存在。`);
      assertIdentity(current, record);
      if (isTerminalWorkflowRunStatus(current.snapshot.status)) return current;
      const terminal = isTerminalWorkflowRunStatus(record.snapshot.status);
      const next = { ...record, pendingToolWrites: terminal ? undefined : current.pendingToolWrites,
        confirmedToolWrites: current.confirmedToolWrites,
        archiveWrite: terminal ? undefined : current.archiveWrite,
        retentionExpiresAt: record.retentionExpiresAt ?? (terminal ? this.now() + this.terminalRetentionMs : undefined) };
      this.assertBudget(next);
      await this.repository.put(db, next);
      return next;
    });
  }

  /** 先于工具派发提交写入意图，事务失败时不调用工具。 */
  async recordToolDispatch(runId: string, nodeId: string, toolId: string): Promise<string> {
    const callId = randomUUID();
    await this.repository.write(async (db) => {
      const current = await this.repository.get(db, runId);
      if (!current || current.snapshot.status !== "running") {
        throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", `Workflow run ${runId} 未处于执行中。`);
      }
      const next = { ...current, pendingToolWrites: { ...current.pendingToolWrites, [callId]: { nodeId, toolId } } };
      this.assertBudget(next);
      await this.repository.put(db, next);
    });
    return callId;
  }

  /** 原子登记成功回执并清除对应的待核对标记。 */
  async confirmToolDispatch(runId: string, callId: string): Promise<void> {
    await this.repository.write(async (db) => {
      const current = await this.repository.get(db, runId);
      const pending = current?.pendingToolWrites;
      const call = pending?.[callId];
      if (!current || !pending || !call) return;
      delete pending[callId];
      current.confirmedToolWrites = [...new Set([...(current.confirmedToolWrites ?? []), call.nodeId])];
      this.assertBudget(current);
      await this.repository.put(db, current);
    });
  }

  /** 原子预留唯一的外部写入。已存在的意图只能读回，不能再次派发。 */
  async beginArchiveWrite(runId: string, write: Omit<WorkflowArchiveWrite, "operationId" | "receipt">) {
    return this.repository.write(async db => {
      const current = await this.repository.get(db, runId);
      if (!current || current.snapshot.status !== "running" || current.tenant) {
        throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", "外部归档只能在执行中的本地原运行操作。");
      }
      const previous = current.archiveWrite;
      if (previous) {
        if (previous.nodeId !== write.nodeId || previous.toolId !== write.toolId || previous.binding !== write.binding || previous.inputHash !== write.inputHash) {
          throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", "外部归档的写入配置或输入已变化。");
        }
        return { write: previous, created: false };
      }
      const operation: WorkflowArchiveWrite = { ...write, operationId: randomUUID() };
      current.archiveWrite = operation;
      current.pendingToolWrites = { ...current.pendingToolWrites, [operation.operationId]: { nodeId: write.nodeId, toolId: write.toolId } };
      this.assertBudget(current);
      await this.repository.put(db, current);
      return { write: operation, created: true };
    });
  }

  /** 先于恢复原生检查点保存已核实的外部回执。 */
  async confirmArchiveWrite(runId: string, operationId: string, receipt: string): Promise<void> {
    await this.repository.write(async db => {
      const current = await this.repository.get(db, runId);
      const write = current?.archiveWrite;
      if (!current || write?.operationId !== operationId || (write.receipt !== undefined && write.receipt !== receipt)) {
        throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", "外部归档的回执与原操作冲突。");
      }
      write.receipt = receipt;
      if (current.pendingToolWrites) delete current.pendingToolWrites[operationId];
      current.confirmedToolWrites = [...new Set([...(current.confirmedToolWrites ?? []), write.nodeId])];
      this.assertBudget(current);
      await this.repository.put(db, current);
    });
  }

  async get(runId: string): Promise<StoredMastraWorkflowRun | null> {
    return this.repository.read((db) => this.repository.get(db, runId, this.now()));
  }

  /** 启动时逐条读取上个进程遗留的运行。 */
  async *listInterruptedCandidates(scope: "organization" | "local"): AsyncGenerator<StoredMastraWorkflowRun> {
    let lastId: string | null = null;
    while (true) {
      const { rows } = await this.repository.read((db) => db.execute(
        `SELECT id FROM orbit_workflow_runs WHERE ${scope === "local" ? "issuer IS NULL" : "issuer IS NOT NULL"} AND status IN ('running', 'queued')
         ${lastId === null ? "" : "AND id > ?"} ORDER BY id LIMIT ?`,
        lastId === null ? [CLEANUP_BATCH_SIZE] : [lastId, CLEANUP_BATCH_SIZE],
      ));
      for (const row of rows) {
        lastId = String(row.id);
        const record = await this.get(lastId);
        if (record && (record.snapshot.status === "running" || record.snapshot.status === "queued")) yield record;
      }
      if (rows.length < CLEANUP_BATCH_SIZE) return;
    }
  }

  /** 仅撤销尚未开始执行的预留记录，不能据此移除已经运行的任务。 */
  async discardUnstarted(runId: string, nativeRunId: string): Promise<void> {
    await this.repository.write((db) => db.execute(
      "DELETE FROM orbit_workflow_runs WHERE id = ? AND status = 'running' AND json_extract(record, '$.nativeRunId') = ?",
      [runId, nativeRunId],
    ));
  }

  private assertBudget(record: StoredMastraWorkflowRun): void {
    assertWorkflowOutputBudget(record.snapshot, WORKFLOW_OUTPUT_LIMITS.snapshotBytes);
    assertWorkflowOutputBudget(record, WORKFLOW_OUTPUT_LIMITS.recordBytes);
  }

  /** 原子登记或比较同一 run 的 interrupt 决定。 */
  async claimInterruptDecision(input: {
    runId: string;
    interruptId: string;
    idempotencyKey: string;
    decisionHash: string;
  }): Promise<"claimed" | "replay" | "conflict"> {
    const now = this.now();
    return this.repository.write(async (db) => {
      const record = await this.repository.get(db, input.runId);
      if (!record) throw new RuntimePortError("RUNTIME_NOT_FOUND", `Workflow run ${input.runId} 不存在。`);
      const current = record.interruptDecision;
      if (current && current.expiresAt > now) {
        const same = current.interruptId === input.interruptId
          && current.idempotencyKey === input.idempotencyKey
          && current.decisionHash === input.decisionHash;
        if (!same) return "conflict";
        return isTerminalWorkflowRunStatus(record.snapshot.status) ? "replay" : "claimed";
      }
      record.interruptDecision = {
        interruptId: input.interruptId,
        idempotencyKey: input.idempotencyKey,
        decisionHash: input.decisionHash,
        createdAt: now,
        expiresAt: now + this.decisionTtlMs,
      };
      this.assertBudget(record);
      await db.execute("UPDATE orbit_workflow_runs SET decision = ?, decision_expires = ? WHERE id = ?", [
        JSON.stringify(record.interruptDecision), record.interruptDecision.expiresAt, input.runId,
      ]);
      return "claimed";
    });
  }

  /** 分批删除过期运行，逐个交给调用方清理关联产物。 */
  async *cleanupExpired(): AsyncGenerator<string> {
    const now = this.now();
    const { rows } = await this.repository.read((db) => db.execute(`SELECT 1 WHERE
      EXISTS (SELECT 1 FROM orbit_workflow_runs WHERE retain_until <= ?) OR
      EXISTS (SELECT 1 FROM orbit_workflow_runs WHERE decision_expires <= ?)`, [now, now]));
    if (rows.length === 0) return;

    while (true) {
      const { removed, cleared } = await this.repository.write(async (db) => {
        const deleted = await db.execute(`DELETE FROM orbit_workflow_runs WHERE id IN (
          SELECT id FROM orbit_workflow_runs WHERE retain_until <= ? LIMIT ?
        ) RETURNING id`, [now, CLEANUP_BATCH_SIZE]);
        const decisions = await db.execute(`UPDATE orbit_workflow_runs SET decision = NULL, decision_expires = NULL WHERE id IN (
          SELECT id FROM orbit_workflow_runs WHERE decision_expires <= ? LIMIT ?
        )`, [now, CLEANUP_BATCH_SIZE]);
        return { removed: deleted.rows.map((row) => String(row.id)), cleared: decisions.rowsAffected };
      });
      yield* removed;
      if (removed.length < CLEANUP_BATCH_SIZE && cleared < CLEANUP_BATCH_SIZE) return;
    }
  }
}
