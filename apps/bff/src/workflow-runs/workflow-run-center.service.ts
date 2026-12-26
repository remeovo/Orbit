import { Inject, Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import type { WorkflowRunCenterFilter, WorkflowRunCenterPage } from "@orbit/runtime-contracts";
import { WORKFLOW_TOOL_RECONCILIATION_REQUIRED, workflowRunReplayBlock, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { parseWorkflowRunPagination, workflowRunActivityCursor } from "./workflow-run-pagination.js";
import { SqliteWorkflowRunsRepository } from "./sqlite-workflow-runs.repository.js";
import { WorkflowRunControlError } from "./workflow-runs.errors.js";
import { WorkflowRunsService } from "./workflow-runs.service.js";

const statuses = ["queued", "running", "waiting", "succeeded", "failed", "cancelled"] as const;
const modes = ["production", "draft", "node-test"] as const;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const refreshBatchSize = 8;

function filterValue<T extends string>(values: readonly T[], value: unknown, name: string) {
  if (value === undefined) return undefined;
  const selected = values.find(item => item === value);
  if (!selected) throw new WorkflowRunControlError(400, "WORKFLOW_RUN_INVALID", `${name}筛选无效。`);
  return selected;
}

/** 同一个源运行与用户确认请求在重连或重启后仍对应同一个 Runtime 运行 ID。 */
function retryRunId(source: string, request: string) {
  const id = createHash("sha256").update(JSON.stringify(["workflow-retry", source, request])).digest("hex");
  const variant = (8 | (parseInt(id[16]!, 16) & 3)).toString(16);
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-4${id.slice(13, 16)}-${variant}${id.slice(17, 20)}-${id.slice(20, 32)}`;
}

/** 本地工作台的跨流程运行索引与重跑入口。 */
@Injectable()
export class WorkflowRunCenterService {
  private nextRefreshPosition = 0;
  private refresh?: { promise: Promise<boolean>; until: number };
  private readonly retries = new Map<string, Promise<WorkflowRunSnapshot>>();

  constructor(
    @Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase,
    @Inject(SqliteWorkflowRunsRepository) private readonly records: SqliteWorkflowRunsRepository,
    @Inject(WorkflowRunsService) private readonly runs: WorkflowRunsService,
  ) {}

  /** 先核对部分活动运行，再应用筛选，避免遗漏刚进入终态的记录。 */
  async list({ workflowId, mode, status, limit, cursor }: Record<string, unknown>): Promise<WorkflowRunCenterPage> {
    this.requireLocal();
    if (workflowId !== undefined && (typeof workflowId !== "string" || !workflowId.trim() || workflowId.length > 512)) {
      throw new WorkflowRunControlError(400, "WORKFLOW_RUN_INVALID", "Workflow 筛选无效。");
    }
    const filter: WorkflowRunCenterFilter = {
      workflowId: typeof workflowId === "string" ? workflowId.trim() : undefined,
      mode: filterValue(modes, mode, "运行类型"), status: filterValue(statuses, status, "运行状态"),
    };
    const { pageSize, after } = parseWorkflowRunPagination(limit, cursor);
    const statusRefreshIncomplete = await this.refreshActive();
    const rows = this.records.listLocalCenterActivity(filter, pageSize + 1, after);
    return {
      items: rows.slice(0, pageSize).map(({ terminal, versionId, startedAt, finishedAt, scheduleId, ...row }) => ({
        ...row, ...(scheduleId ? { scheduleId } : {}), versionId: versionId ?? undefined, startedAt: startedAt ?? undefined, finishedAt: finishedAt ?? undefined,
      })),
      ...(rows.length > pageSize ? { nextCursor: workflowRunActivityCursor(rows[pageSize - 1]!) } : {}),
      ...(statusRefreshIncomplete ? { statusRefreshIncomplete } : {}),
    };
  }

  /** 根据服务端保存的原版本和输入启动，合并同次确认的并发请求。 */
  async retry(sourceId: string, requestId: unknown): Promise<WorkflowRunSnapshot> {
    this.requireLocal();
    if (typeof requestId !== "string" || !uuidPattern.test(requestId)) {
      throw new WorkflowRunControlError(400, "WORKFLOW_RUN_INVALID", "重跑请求 ID 无效。");
    }
    const id = retryRunId(sourceId, requestId);
    const pending = this.retries.get(id);
    if (pending) return pending;
    const task = this.launchRetry(sourceId, id);
    this.retries.set(id, task);
    try { return await task; }
    finally { this.retries.delete(id); }
  }

  private async launchRetry(sourceId: string, id: string) {
    const source = this.records.getRun(sourceId);
    if (!source) throw new WorkflowRunControlError(404, "WORKFLOW_RUN_NOT_FOUND", "原运行已不存在。");
    const blocked = workflowRunReplayBlock(source);
    if (blocked) throw new WorkflowRunControlError(409, source.error?.code === WORKFLOW_TOOL_RECONCILIATION_REQUIRED
      ? source.error.code : "WORKFLOW_RUN_RETRY_UNAVAILABLE", blocked);
    if (source.mode !== "production" || source.status !== "failed" || !source.versionId) {
      throw new WorkflowRunControlError(409, "WORKFLOW_RUN_RETRY_UNAVAILABLE", "只有失败的发布版本运行可以使用原输入重跑。");
    }
    this.runs.assertCanRetry(sourceId);
    const existing = this.records.getRun(id);
    if (existing && existing.status !== "queued") return existing;
    if (existing) {
      try { return await this.runs.get(id); }
      catch (error) {
        if (!(error instanceof WorkflowRunControlError) || error.code !== "WORKFLOW_RUN_NOT_FOUND") throw error;
      }
    }
    return this.runs.start({ workflowId: source.workflowId, mode: "production", versionId: source.versionId, inputs: source.inputs }, id);
  }

  private requireLocal() {
    if (this.storage.isTenantScoped) {
      throw new WorkflowRunControlError(403, "SAAS_CAPABILITY_NOT_ISOLATED", "运行中心仅供本地工作台使用。");
    }
  }

  private refreshActive() {
    if (this.refresh && this.refresh.until > Date.now()) return this.refresh.promise;
    const promise = this.refreshBatch();
    // 合并多个窗口或筛选请求触发的状态查询，限制 Runtime 的并发负载。
    const refresh = { promise, until: Infinity };
    this.refresh = refresh;
    const finish = () => { refresh.until = Date.now() + 2_000; };
    void promise.then(finish, finish);
    return promise;
  }

  private async refreshBatch() {
    let rows = this.records.listLocalRefreshCandidates(refreshBatchSize + 1, this.nextRefreshPosition);
    if (!rows.length && this.nextRefreshPosition) rows = this.records.listLocalRefreshCandidates(refreshBatchSize + 1, 0);
    const batch = rows.slice(0, refreshBatchSize);
    this.nextRefreshPosition = rows.length > refreshBatchSize ? batch[batch.length - 1]!.position : 0;
    const replies = await Promise.allSettled(batch.map(({ id }) => this.runs.get(id, AbortSignal.timeout(2_000))));
    return rows.length > refreshBatchSize || replies.some(reply => reply.status === "rejected");
  }
}
