import { setTimeout as delay } from "node:timers/promises";
import { isLeasableWorkflow, RuntimePortError, WORKFLOW_WORKER_API, WORKFLOW_WORKER_CHECKPOINT_VERSION, workflowWorkerCheckpointNodes, type WorkflowWorkerArchiveDispatch, type WorkflowRuntimePort, type WorkflowWorkerLease } from "@orbit/runtime-contracts";
import { resolveServiceEndpoint } from "@orbit/service-auth";
import { isTerminalWorkflowRunStatus, WorkflowOutputLimitError, type WorkflowRunSnapshot } from "@orbit/workflow-core";

import { workflowWorkerCheckpoints } from "../mastra/workflows/worker-checkpoint-context.js";

const pollMs = 750;
const renewMs = 4_000;

class WorkflowWorkerRequestError extends Error {
  constructor(readonly status: number) {
    super(`Workflow worker control returned HTTP ${status}`);
  }
}

/** Worker 只通过 BFF 领取任务和提交结果。进程内 Runtime 负责独立尝试。 */
export class WorkflowWorker {
  constructor(private readonly runtime: WorkflowRuntimePort, private readonly baseUrl: string, private readonly token: string, private readonly archiveToolId?: string) {
    const url = resolveServiceEndpoint(WORKFLOW_WORKER_API, baseUrl);
    if (url.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
      throw new Error("Workflow worker control requires HTTPS outside loopback");
    }
  }

  async run(signal: AbortSignal) {
    let unavailable = false;
    while (!signal.aborted) {
      try {
        const lease = await this.send<WorkflowWorkerLease | null>("/claim", { checkpointVersion: WORKFLOW_WORKER_CHECKPOINT_VERSION, archiveToolId: this.archiveToolId }, signal);
        unavailable = false;
        if (lease) await this.execute(lease, signal);
      } catch (error) {
        if (!signal.aborted && !unavailable) {
          console.error("Workflow worker request failed", error instanceof WorkflowWorkerRequestError ? error.message : "control connection unavailable");
          unavailable = true;
        }
      }
      try { await delay(pollMs, undefined, { signal }); }
      catch (error) { if (!signal.aborted) throw error; }
    }
  }

  private async execute(lease: WorkflowWorkerLease, stopping: AbortSignal) {
    const { attemptId, runId, command } = lease;
    const eligible = lease.archiveToolId
      ? lease.archiveToolId === this.archiveToolId && lease.checkpoints && workflowWorkerCheckpointNodes(command, lease.archiveToolId).length > 0
      : isLeasableWorkflow(command);
    if (!eligible || command.runId !== attemptId || !("id" in command.workflow)) {
      throw new Error("Worker dispatch is not eligible for leased execution");
    }
    const leaseEnded = new AbortController();
    const signal = AbortSignal.any([stopping, leaseEnded.signal]);
    const path = `/${encodeURIComponent(runId)}`;
    // 获得新的租约窗口后才启动。失效、取消或无法确认续租时都停止写回。
    await this.send(`${path}/renew`, { attemptId }, signal);
    const heartbeat = this.heartbeat(path, attemptId, leaseEnded, signal);
    let snapshot: WorkflowRunSnapshot | null = null;
    let needsCleanup = true;
    try {
      try {
        signal.throwIfAborted();
        const start = () => this.runtime.start({ ...command, requestContext: { ownerId: "local-owner" } });
        if (lease.checkpoints) {
          const results = new Map(lease.checkpoints.map(({ nodeId, result }) => [nodeId, result]));
          const archiveRequest = async <T>(request: () => Promise<T>) => {
            try { return await request(); }
            catch (error) {
              if (!(error instanceof WorkflowWorkerRequestError) || error.status >= 500 || error.status === 409) leaseEnded.abort();
              throw error;
            }
          };
          const archive = lease.archiveToolId ? {
            toolId: lease.archiveToolId, signal,
            begin: (intent: { nodeId: string; binding: string; inputHash: string }, commitSignal: AbortSignal) => archiveRequest(() =>
              this.send<WorkflowWorkerArchiveDispatch>(`${path}/archive-intent`, { attemptId, intent }, commitSignal)),
            confirm: (archiveResult: unknown, commitSignal: AbortSignal) => archiveRequest(() =>
              this.confirm(`${path}/archive-receipt`, { attemptId, archiveResult }, commitSignal)),
          } : undefined;
          snapshot = await workflowWorkerCheckpoints.run({ attemptId, results, archive, save: async (checkpoint, nodeSignal) => {
            const commitSignal = AbortSignal.any([signal, nodeSignal]);
            try {
              await this.confirm(`${path}/checkpoint`, { attemptId, checkpoint }, commitSignal);
              results.set(checkpoint.nodeId, checkpoint.result);
            } catch (error) {
              if (error instanceof WorkflowWorkerRequestError && (error.status === 413 || error.status === 422)) throw new WorkflowOutputLimitError();
              // 失去确认时交回任务，由 BFF 保存的最后一个检查点决定接替位置。
              if (!signal.aborted) console.error("Workflow Worker checkpoint unconfirmed", error instanceof WorkflowWorkerRequestError ? error.message : "control connection unavailable");
              leaseEnded.abort();
              throw error;
            }
          } }, start);
        } else snapshot = await start();
      } catch (error) {
        if (signal.aborted) throw error;
        await this.cancelAttempt(attemptId);
        needsCleanup = false;
        const time = Date.now();
        snapshot = { id: attemptId, workflowId: command.workflow.id, mode: "draft", status: "failed", createdAt: time, finishedAt: time,
          inputs: {}, nodeRuns: {}, error: {
            code: error instanceof RuntimePortError && error.code === "RUNTIME_INPUT_INVALID" ? "WORKFLOW_RUN_INPUT_INVALID" : "WORKFLOW_WORKER_START_FAILED",
            message: "Worker 无法启动本次 Workflow 尝试。",
          } };
      }
      while (!isTerminalWorkflowRunStatus(snapshot.status)) {
        if (snapshot.status === "waiting") throw new Error("A leased Workflow cannot suspend");
        await delay(pollMs, undefined, { signal });
        snapshot = await this.runtime.get(attemptId);
        if (!snapshot) throw new Error("Worker attempt disappeared from Runtime");
      }
      await this.confirm(`${path}/finish`, { attemptId, snapshot }, signal);
    } catch (error) {
      if (!signal.aborted && !(error instanceof WorkflowWorkerRequestError && error.status === 409)) throw error;
    } finally {
      leaseEnded.abort();
      await heartbeat;
      if (needsCleanup && (!snapshot || !isTerminalWorkflowRunStatus(snapshot.status))) await this.cancelAttempt(attemptId);
    }
  }

  private async cancelAttempt(attemptId: string) {
    try { await this.runtime.cancel({ runId: attemptId }); }
    catch (error) {
      if (!(error instanceof RuntimePortError && (error.code === "RUNTIME_TERMINAL_CONFLICT" || error.code === "RUNTIME_NOT_FOUND"))) throw error;
    }
  }

  private async heartbeat(path: string, attemptId: string, leaseEnded: AbortController, signal: AbortSignal) {
    try {
      while (!signal.aborted) {
        await delay(renewMs, undefined, { signal });
        await this.send(`${path}/renew`, { attemptId }, signal);
      }
    } catch { leaseEnded.abort(); }
  }

  private async confirm(path: string, body: object, signal: AbortSignal) {
    try { await this.send(path, body, signal); }
    catch (error) {
      if (signal.aborted || error instanceof WorkflowWorkerRequestError && error.status < 500) throw error;
      // 同一租约可原样重发一次，处理已落库但收不到确认的情况。
      await this.send(path, body, signal);
    }
  }

  private async send<T>(path: string, body: object, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    const response = await fetch(resolveServiceEndpoint(`${WORKFLOW_WORKER_API}${path}`, this.baseUrl), {
      method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new WorkflowWorkerRequestError(response.status);
    }
    const payload: { data: T } = await response.json();
    return payload.data;
  }
}
