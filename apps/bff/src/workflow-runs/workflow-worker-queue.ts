import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { workflowWorkerCheckpointNodes, type StartWorkflowRunCommand, type WorkflowWorkerCheckpoint, type WorkflowWorkerLease } from "@orbit/runtime-contracts";
import { assertWorkflowJsonBudget, assertWorkflowOutputBudget, isTerminalWorkflowRunStatus, stableSerialize, validateWorkflowJsonSchema, WORKFLOW_OUTPUT_LIMITS, WORKFLOW_PAYLOAD_LIMITS, type WorkflowDraft, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { applyCommonHeaders } from "../http/http-utils.js";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { writeStreamChunk } from "../stream-utils.js";
import { WorkflowRunControlError } from "./workflow-runs.errors.js";
import { WORKFLOW_RUNS_REPOSITORY, type WorkflowRunsRepository } from "./workflow-runs.types.js";

export const WORKFLOW_WORKER_ENABLED = Symbol("WORKFLOW_WORKER_ENABLED");
const leaseMs = 15_000;
const maxAttempts = 3;
const queueLimit = 24;

type Job = { run_id: string; attempt_id: string | null; attempts: number; lease_until: number; command_json: string | null; checkpoints_json: string | null };

/** BFF 以单库事务管理产品 ID、领取令牌和可见结果。Worker 无权直接写产品库。 */
@Injectable()
export class WorkflowWorkerQueue {
  constructor(
    @Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase,
    @Inject(WORKFLOW_RUNS_REPOSITORY) private readonly runs: WorkflowRunsRepository,
    @Inject(WORKFLOW_WORKER_ENABLED) readonly enabled: boolean,
  ) {}

  enqueue(command: StartWorkflowRunCommand & { workflow: WorkflowDraft }): WorkflowRunSnapshot {
    return this.storage.database.transaction(() => {
      this.expireExhausted(Date.now());
      const count = this.storage.database.prepare("select count(*) from workflow_worker_jobs where command_json is not null").pluck().get();
      if (Number(count) >= queueLimit) throw new WorkflowRunControlError(429, "WORKFLOW_WORKER_QUEUE_FULL", "Worker 队列已满，请稍后重试。");
      const run: WorkflowRunSnapshot = { id: randomUUID(), workflowId: command.workflow.id, mode: "draft", status: "queued",
        inputs: command.inputs ?? {}, createdAt: Date.now(), nodeRuns: {} };
      // 尝试 ID 长度与产品 ID 相同。为 Worker 启动时注入的受信上下文预留命令空间。
      assertWorkflowJsonBudget({ ...command, runId: run.id, requestContext: { ownerId: "local-owner" } }, WORKFLOW_PAYLOAD_LIMITS.commandBytes);
      this.runs.saveRun(run, undefined, command.workflow);
      const checkpoints = workflowWorkerCheckpointNodes(command).length > 0 ? "[]" : null;
      this.storage.database.prepare("insert into workflow_worker_jobs (run_id,command_json,checkpoints_json,created_at) values (?,?,?,?)")
        .run(run.id, JSON.stringify(command), checkpoints, run.createdAt);
      this.saveStatus(run, 1);
      return run;
    }).immediate();
  }

  claim(now = Date.now(), acceptsCheckpoints = false): WorkflowWorkerLease | null {
    return this.storage.database.transaction(() => {
      this.expireExhausted(now);
      const job = this.storage.database.prepare(`select * from workflow_worker_jobs where command_json is not null and lease_until<=?
        and (checkpoints_json is null or ?) order by created_at,run_id limit 1`).get(now, Number(acceptsCheckpoints)) as Job | undefined;
      if (!job?.command_json) return null;
      const attemptId = randomUUID();
      this.storage.database.prepare("update workflow_worker_jobs set attempt_id=?,attempts=attempts+1,lease_until=? where run_id=?")
        .run(attemptId, now + leaseMs, job.run_id);
      if (!job.attempts) {
        const run = { ...this.runs.getRun(job.run_id)!, status: "running" as const, startedAt: now };
        this.runs.saveRun(run);
        this.saveStatus(run, 2);
      }
      const command = JSON.parse(job.command_json) as StartWorkflowRunCommand;
      return { runId: job.run_id, attemptId, command: { ...command, runId: attemptId },
        ...(job.checkpoints_json ? { checkpoints: JSON.parse(job.checkpoints_json) as WorkflowWorkerCheckpoint[] } : {}) };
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
      const job = this.storage.database.prepare(`select command_json,checkpoints_json from workflow_worker_jobs
        where run_id=? and attempt_id=? and lease_until>? and command_json is not null`)
        .get(runId, attemptId, now) as Pick<Job, "command_json" | "checkpoints_json"> | undefined;
      if (!job?.command_json) return false;
      const invalid = () => new WorkflowRunControlError(400, "WORKFLOW_WORKER_CHECKPOINT_INVALID", "节点结果与任务的检查点顺序或输出定义不匹配。");
      if (!job.checkpoints_json || typeof checkpoint?.nodeId !== "string"
        || !checkpoint.result || typeof checkpoint.result !== "object" || Array.isArray(checkpoint.result)) throw invalid();
      assertWorkflowJsonBudget(checkpoint, WORKFLOW_OUTPUT_LIMITS.nodeBytes);
      const saved = JSON.parse(job.checkpoints_json) as WorkflowWorkerCheckpoint[];
      const existing = saved.find(item => item.nodeId === checkpoint.nodeId);
      if (existing) {
        if (stableSerialize(existing.result) !== stableSerialize(checkpoint.result)) throw invalid();
        return true;
      }
      const ordered = workflowWorkerCheckpointNodes(JSON.parse(job.command_json) as StartWorkflowRunCommand);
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

  finish(runId: string, attemptId: string, snapshot: WorkflowRunSnapshot, now = Date.now()): boolean {
    return this.storage.database.transaction(() => {
      const job = this.storage.database.prepare("select attempt_id, lease_until, command_json is not null as pending from workflow_worker_jobs where run_id=?")
        .get(runId) as { attempt_id: string | null; lease_until: number; pending: number } | undefined;
      if (!job || job.attempt_id !== attemptId) return false;
      // 同一尝试重发已提交的回执时，只确认收到，不更新已保存的结果。
      if (!job.pending) return true;
      if (job.lease_until <= now) return false;
      const current = this.runs.getRun(runId)!;
      if (!snapshot || snapshot.id !== attemptId || snapshot.workflowId !== current.workflowId || snapshot.mode !== "draft"
        || !isTerminalWorkflowRunStatus(snapshot.status) || !snapshot.nodeRuns || typeof snapshot.nodeRuns !== "object" || Array.isArray(snapshot.nodeRuns)) {
        throw new WorkflowRunControlError(400, "WORKFLOW_WORKER_RESULT_INVALID", "Worker 结果与当前尝试不匹配。");
      }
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
    const job = this.storage.database.prepare(`select command_json is not null and attempts>=? and lease_until<=? as exhausted
      from workflow_worker_jobs where run_id=?`).get(maxAttempts, now, runId) as { exhausted: number } | undefined;
    if (!job) return null;
    if (!job.exhausted) return this.runs.getRun(runId);
    return this.storage.database.transaction(() => {
      this.expireExhausted(now, runId);
      return this.runs.getRun(runId);
    }).immediate();
  }

  cancel(runId: string): WorkflowRunSnapshot | null {
    if (this.storage.isTenantScoped) return null;
    return this.storage.database.transaction(() => {
      if (!this.storage.database.prepare("select 1 from workflow_worker_jobs where run_id=?").get(runId)) return null;
      const run = this.runs.getRun(runId);
      if (!run || isTerminalWorkflowRunStatus(run.status)) return run;
      const cancelled: WorkflowRunSnapshot = { ...run, status: "cancelled", finishedAt: Date.now() };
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
      where command_json is not null and attempts>=? and lease_until<=? and (? is null or run_id=?)`)
      .pluck().all(maxAttempts, now, onlyRunId ?? null, onlyRunId ?? null) as string[];
    for (const runId of expired) {
      const run = this.runs.getRun(runId)!;
      this.finishRun({ ...run, status: "failed", finishedAt: now, error: {
        code: "WORKFLOW_WORKER_ATTEMPTS_EXHAUSTED", message: "Worker 租约多次过期，运行已停止。",
      } });
    }
  }

  private finishRun(run: WorkflowRunSnapshot, completedAttempt: string | null = null) {
    this.storage.database.prepare("update workflow_worker_jobs set command_json=null, checkpoints_json=null, attempt_id=?, lease_until=0 where run_id=?")
      .run(completedAttempt, run.id);
    this.runs.saveRun(run);
    this.saveStatus(run, 3);
  }

  private saveStatus(run: WorkflowRunSnapshot, id: number) {
    this.runs.saveEvent({ id, runId: run.id, at: Date.now(), type: "run.status", status: run.status, error: run.error });
  }
}
