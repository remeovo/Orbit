import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { verifiedWorkflowArchiveReceipt, workflowWorkerCheckpointNodes, type WorkflowWorkerArchiveDispatch, type WorkflowWorkerArchiveOperation, type StartWorkflowRunCommand, type WorkflowWorkerCheckpoint, type WorkflowWorkerLease } from "@orbit/runtime-contracts";
import { assertWorkflowJsonBudget, assertWorkflowOutputBudget, isTerminalWorkflowRunStatus, stableSerialize, validateWorkflowJsonSchema, WORKFLOW_OUTPUT_LIMITS, WORKFLOW_PAYLOAD_LIMITS, WORKFLOW_TOOL_RECONCILIATION_REQUIRED, type WorkflowDraft, type WorkflowRunSnapshot, type WorkflowRuntimeEvent } from "@orbit/workflow-core";
import { applyCommonHeaders } from "../http/http-utils.js";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { writeStreamChunk } from "../stream-utils.js";
import { WorkflowRunControlError } from "./workflow-runs.errors.js";
import { WORKFLOW_RUNS_REPOSITORY, type WorkflowRunsRepository } from "./workflow-runs.types.js";

export const WORKFLOW_WORKER_ENABLED = Symbol("WORKFLOW_WORKER_ENABLED");
export const WORKFLOW_WORKER_ARCHIVE_TOOL = Symbol("WORKFLOW_WORKER_ARCHIVE_TOOL");
const leaseMs = 15_000;
const maxAttempts = 3;
const queueLimit = 24;
// 待核对任务保留正文，但只有活动运行参与领取和队列容量统计。
const activeJob = `command_json is not null and exists (select 1 from workflow_runs
  where issuer=workflow_worker_jobs.issuer and tenant_id=workflow_worker_jobs.tenant_id
  and id=workflow_worker_jobs.run_id and status in ('queued','running'))`;
const digest = /^[a-f0-9]{64}$/;

type ArchiveIntent = { nodeId: string; binding: string; inputHash: string };

type Job = {
  run_id: string;
  attempt_id: string | null;
  attempts: number;
  lease_until: number;
  command_json: string | null;
  checkpoints_json: string | null;
  archive_tool_id: string | null;
  archive_json: string | null;
  archive_recovery_id: string | null;
};

/** BFF 以单库事务管理产品 ID、领取令牌和可见结果。Worker 无权直接写产品库。 */
@Injectable()
export class WorkflowWorkerQueue {
  constructor(
    @Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase,
    @Inject(WORKFLOW_RUNS_REPOSITORY) private readonly runs: WorkflowRunsRepository,
    @Inject(WORKFLOW_WORKER_ENABLED) readonly enabled: boolean,
    @Inject(WORKFLOW_WORKER_ARCHIVE_TOOL) readonly archiveToolId?: string,
  ) {}

  enqueue(command: StartWorkflowRunCommand & { workflow: WorkflowDraft }): WorkflowRunSnapshot {
    return this.storage.database.transaction(() => {
      this.expireExhausted(Date.now());
      this.assertQueueCapacity();
      const run: WorkflowRunSnapshot = { id: randomUUID(), workflowId: command.workflow.id, mode: "draft", status: "queued",
        inputs: command.inputs ?? {}, createdAt: Date.now(), nodeRuns: {} };
      // 尝试 ID 长度与产品 ID 相同。为 Worker 启动时注入的受信上下文预留命令空间。
      assertWorkflowJsonBudget({ ...command, runId: run.id, requestContext: { ownerId: "local-owner" } }, WORKFLOW_PAYLOAD_LIMITS.commandBytes);
      this.runs.saveRun(run, undefined, command.workflow);
      const archiveToolId = this.archiveToolId && workflowWorkerCheckpointNodes(command, this.archiveToolId).length > 0 ? this.archiveToolId : null;
      const checkpoints = archiveToolId || workflowWorkerCheckpointNodes(command).length > 0 ? "[]" : null;
      this.storage.database.prepare("insert into workflow_worker_jobs (run_id,command_json,checkpoints_json,archive_tool_id,created_at) values (?,?,?,?,?)")
        .run(run.id, JSON.stringify(command), checkpoints, archiveToolId, run.createdAt);
      this.saveStatus(run);
      return run;
    }).immediate();
  }

  claim(now = Date.now(), acceptsCheckpoints = false, archiveToolId?: string): WorkflowWorkerLease | null {
    return this.storage.database.transaction(() => {
      this.expireExhausted(now);
      const job = this.storage.database.prepare(`select * from workflow_worker_jobs where ${activeJob} and lease_until<=?
        and (checkpoints_json is null or ?) and (archive_tool_id is null or archive_tool_id=? and archive_tool_id=?)
        order by created_at,run_id limit 1`).get(now, Number(acceptsCheckpoints), archiveToolId ?? null, this.archiveToolId ?? null) as Job | undefined;
      if (!job?.command_json) return null;
      const attemptId = randomUUID();
      this.storage.database.prepare("update workflow_worker_jobs set attempt_id=?,attempts=attempts+1,lease_until=? where run_id=?")
        .run(attemptId, now + leaseMs, job.run_id);
      if (!job.attempts) {
        const current = this.runs.getRun(job.run_id)!;
        const run = { ...current, status: "running" as const, startedAt: current.startedAt ?? now };
        this.runs.saveRun(run);
        this.saveStatus(run);
      }
      const command = JSON.parse(job.command_json) as StartWorkflowRunCommand;
      return { runId: job.run_id, attemptId, command: { ...command, runId: attemptId },
        ...(job.checkpoints_json ? { checkpoints: JSON.parse(job.checkpoints_json) as WorkflowWorkerCheckpoint[] } : {}),
        ...(job.archive_tool_id ? { archiveToolId: job.archive_tool_id } : {}) };
    }).immediate();
  }

  renew(runId: string, attemptId: string, now = Date.now()): boolean {
    return this.storage.database.prepare(`update workflow_worker_jobs set lease_until=?
      where run_id=? and attempt_id=? and lease_until>? and command_json is not null`)
      .run(now + leaseMs, runId, attemptId, now).changes === 1;
  }

  /** 只接受当前租约按串行顺序提交的业务输出。已确认的节点输出不可更换。 */
  saveCheckpoint(runId: string, attemptId: string, checkpoint: WorkflowWorkerCheckpoint, now = Date.now()): boolean {
    return this.storage.database.transaction(() => {
      const job = this.storage.database.prepare(`select command_json,checkpoints_json,archive_tool_id,archive_json from workflow_worker_jobs
        where run_id=? and attempt_id=? and lease_until>? and command_json is not null`)
        .get(runId, attemptId, now) as Pick<Job, "command_json" | "checkpoints_json" | "archive_tool_id" | "archive_json"> | undefined;
      if (!job?.command_json) return false;
      const invalid = () => new WorkflowRunControlError(400, "WORKFLOW_WORKER_CHECKPOINT_INVALID", "节点结果与任务的检查点顺序或输出定义不匹配。");
      if (!job.checkpoints_json || (job.archive_tool_id && !readArchive(job.archive_json)?.receipt) || typeof checkpoint?.nodeId !== "string"
        || !checkpoint.result || typeof checkpoint.result !== "object" || Array.isArray(checkpoint.result)) throw invalid();
      assertWorkflowJsonBudget(checkpoint, WORKFLOW_OUTPUT_LIMITS.nodeBytes);
      const saved = JSON.parse(job.checkpoints_json) as WorkflowWorkerCheckpoint[];
      const existing = saved.find(item => item.nodeId === checkpoint.nodeId);
      if (existing) {
        if (stableSerialize(existing.result) !== stableSerialize(checkpoint.result)) throw invalid();
        return true;
      }
      const ordered = workflowWorkerCheckpointNodes(JSON.parse(job.command_json) as StartWorkflowRunCommand, job.archive_tool_id ?? undefined);
      const node = ordered[saved.length];
      if (node?.id !== checkpoint.nodeId || validateWorkflowJsonSchema(checkpoint.result, node.config.outputSchema, node.id, ["output"])
        .some(item => item.severity === "error")) throw invalid();
      const updated = [...saved, { nodeId: checkpoint.nodeId, result: checkpoint.result }];
      assertWorkflowJsonBudget(updated, WORKFLOW_OUTPUT_LIMITS.frameBytes);
      this.storage.database.prepare("update workflow_worker_jobs set checkpoints_json=? where run_id=?")
        .run(JSON.stringify(updated), runId);
      return true;
    }).immediate();
  }

  /** 同一产品运行只签发一次写入许可，后继 Worker 只取得查询所需的原始操作 ID。 */
  beginArchive(runId: string, attemptId: string, intent: ArchiveIntent, now = Date.now()): WorkflowWorkerArchiveDispatch | null {
    return this.storage.database.transaction(() => {
      const job = this.archiveJob(runId, attemptId, now);
      if (!job?.command_json) return null;
      const { workflow } = JSON.parse(job.command_json) as StartWorkflowRunCommand;
      if (typeof intent?.binding !== "string" || !digest.test(intent.binding) || typeof intent.inputHash !== "string"
        || !digest.test(intent.inputHash) || !workflow.nodes.some(node => node.id === intent.nodeId && node.kind === "builtin"
          && node.type === "tool" && node.config.toolId === job.archive_tool_id)) throw archiveInvalid();
      const previous = readArchive(job.archive_json);
      if (previous) {
        if (previous.binding !== intent.binding || previous.inputHash !== intent.inputHash) throw archiveInvalid();
        return { ...previous, mayWrite: false };
      }
      const write = { operationId: randomUUID(), inputHash: intent.inputHash, binding: intent.binding };
      this.storage.database.prepare("update workflow_worker_jobs set archive_json=? where run_id=?").run(JSON.stringify(write), runId);
      return { ...write, mayWrite: true };
    }).immediate();
  }

  /** 校验回执属于同一笔外部操作，拒绝旧租约或尝试覆盖原回执。 */
  confirmArchive(runId: string, attemptId: string, result: unknown, now = Date.now()): boolean {
    return this.storage.database.transaction(() => {
      const job = this.archiveJob(runId, attemptId, now);
      if (!job) return false;
      const write = readArchive(job.archive_json);
      const receipt = write && verifiedWorkflowArchiveReceipt(result, write);
      if (!write || !receipt || (write.receipt && write.receipt !== receipt)) throw archiveInvalid();
      if (!write.receipt) this.storage.database.prepare("update workflow_worker_jobs set archive_json=? where run_id=?")
        .run(JSON.stringify({ ...write, receipt }), runId);
      return true;
    }).immediate();
  }

  private archiveJob(runId: string, attemptId: string, now: number) {
    return this.storage.database.prepare(`select command_json,archive_tool_id,archive_json from workflow_worker_jobs
      where run_id=? and attempt_id=? and lease_until>? and command_json is not null and archive_tool_id=?`)
      .get(runId, attemptId, now, this.archiveToolId ?? null) as Pick<Job, "command_json" | "archive_tool_id" | "archive_json"> | undefined;
  }

  finish(runId: string, attemptId: string, snapshot: WorkflowRunSnapshot, now = Date.now()): boolean {
    return this.storage.database.transaction(() => {
      const job = this.storage.database.prepare("select attempt_id, lease_until, archive_tool_id, archive_json, command_json is not null as pending from workflow_worker_jobs where run_id=?")
        .get(runId) as Pick<Job, "attempt_id" | "lease_until" | "archive_tool_id" | "archive_json"> & { pending: number } | undefined;
      if (!job || job.attempt_id !== attemptId) return false;
      // 同一尝试重发已提交的回执时，只确认收到，不更新已保存的结果。
      if (!job.pending) return true;
      if (job.lease_until <= now) return false;
      const current = this.runs.getRun(runId)!;
      if (!snapshot || snapshot.id !== attemptId || snapshot.workflowId !== current.workflowId || snapshot.mode !== "draft"
        || !isTerminalWorkflowRunStatus(snapshot.status) || !snapshot.nodeRuns || typeof snapshot.nodeRuns !== "object" || Array.isArray(snapshot.nodeRuns)) {
        throw new WorkflowRunControlError(400, "WORKFLOW_WORKER_RESULT_INVALID", "Worker 结果与当前尝试不匹配。");
      }
      if (snapshot.status === "succeeded" && job.archive_tool_id && !readArchive(job.archive_json)?.receipt) throw archiveInvalid();
      assertWorkflowOutputBudget(snapshot, WORKFLOW_OUTPUT_LIMITS.snapshotBytes);
      // 外部可见的输入、起点和运行 ID 始终来自 BFF，尝试 ID 不进入投影。
      this.finishRun({ ...current, status: snapshot.status, nodeRuns: snapshot.nodeRuns,
        output: snapshot.status === "succeeded" ? snapshot.output : undefined, error: snapshot.error, finishedAt: now }, attemptId);
      return true;
    }).immediate();
  }

  get(runId: string): WorkflowRunSnapshot | null {
    if (this.storage.isTenantScoped) return null;
    const now = Date.now();
    const job = this.storage.database.prepare(`select (${activeJob}) and attempts>=? and lease_until<=? as exhausted
      from workflow_worker_jobs where run_id=?`).get(maxAttempts, now, runId) as { exhausted: number } | undefined;
    if (!job) return null;
    if (!job.exhausted) return this.runs.getRun(runId);
    return this.storage.database.transaction(() => {
      this.expireExhausted(now, runId);
      return this.runs.getRun(runId);
    }).immediate();
  }

  /** 用当前核对令牌重排原任务，保留已派发意图和原操作 ID。 */
  recover(runId: string, recoveryId: string): WorkflowRunSnapshot | null {
    if (this.storage.isTenantScoped) return null;
    return this.storage.database.transaction(() => {
      const job = this.storage.database.prepare("select archive_tool_id,archive_recovery_id from workflow_worker_jobs where run_id=?")
        .get(runId) as Pick<Job, "archive_tool_id" | "archive_recovery_id"> | undefined;
      if (!job) return null;
      this.expireExhausted(Date.now(), runId);
      const current = this.runs.getRun(runId);
      if (!current) return null;
      if (current.status !== "waiting" && current.status !== "cancelled" && job.archive_recovery_id === recoveryId) return current;
      if (current.status !== "waiting" || current.waiting?.recovery?.kind !== "tool-reconciliation" || current.waiting.recovery.id !== recoveryId) {
        throw new WorkflowRunControlError(409, "WORKFLOW_RUN_RECOVERY_UNAVAILABLE", "运行没有可用的核对请求，或核对请求已失效。");
      }
      if (!this.enabled || !job.archive_tool_id || job.archive_tool_id !== this.archiveToolId) {
        throw new WorkflowRunControlError(409, "WORKFLOW_RUN_RECOVERY_UNAVAILABLE", "原归档 Worker 配置不可用，请恢复配置后再核对。");
      }
      this.assertQueueCapacity();
      this.storage.database.prepare("update workflow_worker_jobs set attempts=0, archive_recovery_id=? where run_id=?")
        .run(recoveryId, runId);
      // 排队和查账期间继续阻止主对话按原输入复跑。
      const queued: WorkflowRunSnapshot = { ...current, status: "queued", waiting: undefined };
      this.runs.saveRun(queued);
      this.saveStatus(queued);
      return queued;
    }).immediate();
  }

  cancel(runId: string): WorkflowRunSnapshot | null {
    if (this.storage.isTenantScoped) return null;
    return this.storage.database.transaction(() => {
      if (!this.storage.database.prepare("select 1 from workflow_worker_jobs where run_id=?").get(runId)) return null;
      const run = this.runs.getRun(runId);
      if (!run || isTerminalWorkflowRunStatus(run.status)) return run;
      const cancelled: WorkflowRunSnapshot = { ...run, status: "cancelled", waiting: undefined, error: undefined, finishedAt: Date.now() };
      this.finishRun(cancelled);
      return cancelled;
    }).immediate();
  }

  /** 状态事件由产品库重放，Worker 本地尝试过程不会被订阅为同一个运行。 */
  async stream(runId: string, req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    let cursor = Math.max(Number(url.searchParams.get("since_id") ?? 0), Number(req.headers["last-event-id"] ?? 0));
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new WorkflowRunControlError(400, "WORKFLOW_RUN_INVALID", "事件游标无效。");
    const abort = new AbortController();
    const close = () => abort.abort();
    res.once("close", close);
    applyCommonHeaders(res);
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    res.flushHeaders();
    try {
      while (!abort.signal.aborted) {
        const run = this.get(runId);
        for (const event of this.runs.listEvents(runId, cursor)) {
          if (!await writeStreamChunk(res, `event: ${event.type}\nid: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`)) return;
          cursor = event.id;
        }
        if (!run || isTerminalWorkflowRunStatus(run.status)) return;
        await delay(750, undefined, { signal: abort.signal });
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        console.error("Workflow worker event stream failed", error instanceof Error ? error.name : "Unknown failure");
        res.destroy();
      }
    } finally { res.off("close", close); res.end(); }
  }

  private expireExhausted(now: number, onlyRunId?: string) {
    const expired = this.storage.database.prepare(`select run_id from workflow_worker_jobs
      where ${activeJob} and attempts>=? and lease_until<=? and (? is null or run_id=?)`)
      .pluck().all(maxAttempts, now, onlyRunId ?? null, onlyRunId ?? null) as string[];
    for (const runId of expired) {
      const run = this.runs.getRun(runId)!;
      this.finishRun({ ...run, status: "failed", finishedAt: now, error: {
        code: "WORKFLOW_WORKER_ATTEMPTS_EXHAUSTED", message: "Worker 租约多次过期，运行已停止。",
      } });
    }
  }

  private finishRun(run: WorkflowRunSnapshot, completedAttempt: string | null = null) {
    const archived = this.storage.database.prepare("select archive_tool_id,archive_json from workflow_worker_jobs where run_id=?")
      .get(run.id) as Pick<Job, "archive_tool_id" | "archive_json">;
    const write = readArchive(archived.archive_json);
    if (write && run.status !== "succeeded") {
      run.error = write.receipt ? {
        code: run.error?.code ?? "WORKFLOW_CANCELLED", message: run.error?.message ?? "运行已取消，外部归档已确认。",
        details: { ...run.error?.details, confirmedToolWrite: true, operationId: write.operationId },
      } : {
        code: WORKFLOW_TOOL_RECONCILIATION_REQUIRED, message: `外部归档结果待核对。操作 ID ${write.operationId}。`,
        details: { unconfirmedToolWrite: true, operationId: write.operationId },
      };
    }
    if (run.status === "failed" && write && !write.receipt) {
      const node = this.runs.getDefinition(run.id)?.nodes.find(node => node.kind === "builtin"
        && node.type === "tool" && node.config.toolId === archived.archive_tool_id);
      if (!node) throw archiveInvalid();
      const waiting = { nodeId: node.id, reason: "尚未确认原归档回执，可稍后再次核对。",
        recovery: { id: randomUUID(), kind: "tool-reconciliation" as const } };
      // 旧租约立即失效。重新领取前，原任务和派发意图留在同一事务中。
      this.storage.database.prepare("update workflow_worker_jobs set attempt_id=null, lease_until=0 where run_id=?").run(run.id);
      this.runs.saveRun({ ...run, status: "waiting", finishedAt: undefined, waiting });
      this.runs.saveEvent({ ...this.nextEvent(run.id), type: "run.waiting", ...waiting });
      return;
    }
    this.storage.database.prepare("update workflow_worker_jobs set command_json=null, checkpoints_json=null, archive_json=null, attempt_id=?, lease_until=0 where run_id=?")
      .run(completedAttempt, run.id);
    this.runs.saveRun(run);
    this.saveStatus(run);
  }

  private assertQueueCapacity() {
    const count = this.storage.database.prepare(`select count(*) from workflow_worker_jobs where ${activeJob}`).pluck().get();
    if (Number(count) >= queueLimit) throw new WorkflowRunControlError(429, "WORKFLOW_WORKER_QUEUE_FULL", "Worker 队列已满，请稍后重试。");
  }

  private nextEvent(runId: string): Pick<WorkflowRuntimeEvent, "id" | "runId" | "at"> {
    const latest = this.storage.database.prepare("select max(event_id) from workflow_events where issuer='' and tenant_id='' and run_id=?")
      .pluck().get(runId);
    return { id: Number(latest) + 1, runId, at: Date.now() };
  }

  private saveStatus(run: WorkflowRunSnapshot) {
    this.runs.saveEvent({ ...this.nextEvent(run.id), type: "run.status", status: run.status, error: run.error });
  }
}

function archiveInvalid() {
  return new WorkflowRunControlError(400, "WORKFLOW_WORKER_ARCHIVE_INVALID", "归档操作、服务绑定或回执与原任务不匹配。");
}

function readArchive(value: string | null): WorkflowWorkerArchiveOperation | undefined {
  return value ? JSON.parse(value) as WorkflowWorkerArchiveOperation : undefined;
}
