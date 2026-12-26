import { AGENT_TEST_WORKFLOW_PREFIX } from "./workflow-runs.types.js";
import type { WorkflowRunCenterFilter, WorkflowRunCenterItem } from "@orbit/runtime-contracts";
import { currentOrganizationAccess } from "../identity/organization-authorization.js";
import { requireTenantContext } from "../identity/tenant-context.js";
import type { BrowserWorkflowRunSummary } from "@orbit/runtime-contracts";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { applyWorkflowRuntimeEventToSnapshot, type WorkflowRuntimeEvent, type WorkflowDraft } from "@orbit/workflow-core";
import { assertWorkflowOutputBudget, WORKFLOW_OUTPUT_LIMITS } from "@orbit/workflow-core";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import type { WorkflowRunActivityPosition } from "./workflow-run-pagination.js";
import type { WorkflowNodeRunSnapshot, WorkflowRunSnapshot, WorkflowRunsRepository } from "./workflow-runs.types.js";

type RunRow = {
  id: string;
  workflow_id: string;
  version_id: string | null;
  content_hash: string | null;
  mode: WorkflowRunSnapshot["mode"];
  status: WorkflowRunSnapshot["status"];
  input_json: string;
  output_json: string | null;
  error_json: string | null;
  node_instances_json: string | null;
  child_runs_json: string | null;
  waiting_json: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
};

type NodeRunRow = {
  node_id: string;
  status: WorkflowNodeRunSnapshot["status"];
  attempt: number;
  input_json: string | null;
  output_json: string | null;
  error_json: string | null;
  started_at: number | null;
  finished_at: number | null;
  duration_ms: number | null;
};

function parseObject(value: string | null): Record<string, unknown> | undefined {
  return value ? JSON.parse(value) as Record<string, unknown> : undefined;
}

// 公开的组织历史保留普通运行，带文件的运行只向所属空间的成员及 Owner 展示。
const visibleInOrganization = `not exists (select 1 from agent_space_workflow_data d
  where d.issuer=workflow_runs.issuer and d.tenant_id=workflow_runs.tenant_id and d.run_id=workflow_runs.id
    and not (@canReadSpace and (@canManageSpace or exists (select 1 from agent_space_members m
      where m.issuer=d.issuer and m.space_id=d.space_id and m.subject=@viewer))))`;

const DEFAULT_TERMINAL_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

/** SQLite 运行索引；所有状态事实均来自 Agent 快照和事件。 */
@Injectable()
export class SqliteWorkflowRunsRepository implements WorkflowRunsRepository {
  private readonly now: () => number;
  private readonly terminalRetentionMs: number;

  constructor(
    @Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase,
    @Optional() options?: { now?: () => number; terminalRetentionMs?: number },
  ) {
    this.now = options?.now ?? Date.now;
    this.terminalRetentionMs = options?.terminalRetentionMs ?? DEFAULT_TERMINAL_RETENTION_MS;
  }

  saveRun(run: WorkflowRunSnapshot, initiatedBy?: string, definition?: WorkflowDraft): void {
    assertWorkflowOutputBudget(run, WORKFLOW_OUTPUT_LIMITS.snapshotBytes);
    const { issuer, tenantId } = this.storage.tenantScope();
    this.cleanupExpired();
    this.storage.database.transaction(() => {
      const current = this.storage.database.prepare("select status from workflow_runs where issuer = ? and tenant_id = ? and id = ?")
        .get(issuer, tenantId, run.id) as { status: string } | undefined;
      if (current && ["succeeded", "failed", "cancelled"].includes(current.status) && current.status !== run.status) return;
      this.storage.database.prepare(`
        insert into workflow_runs(issuer, tenant_id, id, workflow_id, version_id, content_hash, mode, status, input_json, output_json, error_json, node_instances_json, child_runs_json, waiting_json, created_at, started_at, finished_at, initiated_by)
        values (@issuer, @tenantId, @id, @workflowId, @versionId, @contentHash, @mode, @status, @inputs, @output, @error, @nodeInstances, @childRuns, @waiting, @createdAt, @startedAt, @finishedAt, @initiatedBy)
        on conflict(issuer, tenant_id, id) do update set
          status = excluded.status,
          version_id = case when workflow_runs.status = 'queued' then excluded.version_id else workflow_runs.version_id end,
          content_hash = case when workflow_runs.status = 'queued' then excluded.content_hash else workflow_runs.content_hash end,
          input_json = case when workflow_runs.status = 'queued' then excluded.input_json else workflow_runs.input_json end,
          output_json = excluded.output_json,
          error_json = excluded.error_json,
          node_instances_json = excluded.node_instances_json,
          child_runs_json = excluded.child_runs_json,
          waiting_json = excluded.waiting_json,
          started_at = excluded.started_at,
          finished_at = excluded.finished_at
      `).run({
        issuer,
        tenantId,
        id: run.id,
        initiatedBy: initiatedBy ?? null,
        workflowId: run.workflowId,
        versionId: run.versionId ?? null,
        contentHash: run.contentHash ?? null,
        mode: run.mode,
        status: run.status,
        inputs: JSON.stringify(run.inputs),
        output: run.output === undefined ? null : JSON.stringify(run.output),
        error: run.error === undefined ? null : JSON.stringify(run.error),
        nodeInstances: run.nodeInstances === undefined ? null : JSON.stringify(run.nodeInstances),
        childRuns: run.childRuns === undefined ? null : JSON.stringify(run.childRuns),
        waiting: run.waiting === undefined ? null : JSON.stringify(run.waiting),
        createdAt: run.createdAt,
        startedAt: run.startedAt ?? null,
        finishedAt: run.finishedAt ?? null,
      });
      if (definition) this.storage.database.prepare("update workflow_runs set definition_json = ? where issuer = ? and tenant_id = ? and id = ? and definition_json is null")
        .run(JSON.stringify(definition), issuer, tenantId, run.id);
      for (const node of Object.values(run.nodeRuns)) this.saveNode(run.id, node);
    })();
  }

  getInitiator(runId: string): string | null {
    const { issuer, tenantId } = this.storage.tenantScope();
    const row = this.storage.database.prepare("select initiated_by from workflow_runs where issuer = ? and tenant_id = ? and id = ?")
      .get(issuer, tenantId, runId) as { initiated_by: string | null } | undefined;
    return row?.initiated_by ?? null;
  }

  /** 定义仅首次写入，运行状态更新不能替换原始流程。 */
  getDefinition(runId: string): WorkflowDraft | null {
    const { issuer, tenantId } = this.storage.tenantScope();
    this.cleanupExpired();
    const row = this.storage.database.prepare("select definition_json from workflow_runs where issuer = ? and tenant_id = ? and id = ?").get(issuer, tenantId, runId) as { definition_json: string | null } | undefined;
    return row?.definition_json ? JSON.parse(row.definition_json) as WorkflowDraft : null;
  }

  discardQueued(runId: string): void {
    const { issuer, tenantId } = this.storage.tenantScope();
    this.storage.database.prepare("delete from workflow_runs where issuer = ? and tenant_id = ? and id = ? and status = 'queued'")
      .run(issuer, tenantId, runId);
  }

  confirmQueued(run: WorkflowRunSnapshot): void {
    const { issuer, tenantId } = this.storage.tenantScope();
    this.storage.database.transaction(() => {
      const queued = this.storage.database.prepare("select 1 from workflow_runs where issuer = ? and tenant_id = ? and id = ? and status = 'queued'")
        .get(issuer, tenantId, run.id);
      if (queued) this.saveRun(run);
    })();
  }

  getRun(runId: string): WorkflowRunSnapshot | null {
    const { issuer, tenantId } = this.storage.tenantScope();
    this.cleanupExpired();
    const run = this.storage.database.prepare("select * from workflow_runs where issuer = ? and tenant_id = ? and id = ?")
      .get(issuer, tenantId, runId) as RunRow | undefined;
    if (!run) return null;
    const nodes = this.storage.database.prepare("select * from workflow_node_runs where issuer = ? and tenant_id = ? and run_id = ? order by node_id")
      .all(issuer, tenantId, runId) as NodeRunRow[];
    return {
      id: run.id,
      workflowId: run.workflow_id,
      versionId: run.version_id ?? undefined,
      contentHash: run.content_hash ?? undefined,
      mode: run.mode,
      status: run.status,
      inputs: parseObject(run.input_json) ?? {},
      output: parseObject(run.output_json),
      error: parseObject(run.error_json) as WorkflowRunSnapshot["error"],
      nodeInstances: parseObject(run.node_instances_json) as WorkflowRunSnapshot["nodeInstances"],
      childRuns: parseObject(run.child_runs_json) as WorkflowRunSnapshot["childRuns"],
      waiting: parseObject(run.waiting_json) as WorkflowRunSnapshot["waiting"],
      createdAt: run.created_at,
      startedAt: run.started_at ?? undefined,
      finishedAt: run.finished_at ?? undefined,
      nodeRuns: Object.fromEntries(nodes.map((node) => [node.node_id, {
        nodeId: node.node_id,
        status: node.status,
        attempt: node.attempt,
        input: parseObject(node.input_json),
        output: parseObject(node.output_json),
        error: parseObject(node.error_json) as WorkflowNodeRunSnapshot["error"],
        startedAt: node.started_at ?? undefined,
        finishedAt: node.finished_at ?? undefined,
        durationMs: node.duration_ms ?? undefined,
      }])),
    };
  }

  /** 按工作流读取近期运行投影，独立 Agent 测试也沿用同一保留期。 */
  listByWorkflow(workflowId: string, limit = 10): WorkflowRunSnapshot[] {
    const { issuer, tenantId } = this.storage.tenantScope();
    this.cleanupExpired();
    const rows = this.storage.database.prepare("select id from workflow_runs where issuer = ? and tenant_id = ? and workflow_id = ? order by created_at desc, rowid desc limit ?")
      .all(issuer, tenantId, workflowId, limit) as Array<{ id: string }>;
    return rows.flatMap(({ id }) => { const run = this.getRun(id); return run ? [run] : []; });
  }

  listActivity(workflowId: string, limit = 10): BrowserWorkflowRunSummary[] {
    const { issuer, tenantId } = this.storage.tenantScope();
    this.cleanupExpired();
    return this.storage.database.prepare(`select id, workflow_id as workflowId, mode, status,
      created_at as createdAt, initiated_by as initiatedBy from workflow_runs
      where issuer = @issuer and tenant_id = @tenantId and workflow_id = @workflowId and ${visibleInOrganization}
      order by case when status in ('succeeded', 'failed', 'cancelled') then 1 else 0 end,
      created_at desc, rowid desc limit @limit`).all({ issuer, tenantId, workflowId, limit, ...this.spaceViewer() }) as BrowserWorkflowRunSummary[];
  }

  listActivityAfter(workflowId: string, limit: number, after?: WorkflowRunActivityPosition) {
    const { issuer, tenantId } = this.storage.tenantScope();
    this.cleanupExpired();
    const rows = this.storage.database.prepare(`
      with activity as (
        select id, workflow_id as workflowId, mode, status, created_at as createdAt, initiated_by as initiatedBy,
          case when status in ('succeeded', 'failed', 'cancelled') then 1 else 0 end as terminal
        from workflow_runs where issuer = @issuer and tenant_id = @tenantId and workflow_id = @workflowId and ${visibleInOrganization}
      )
      select * from activity
      where @terminal is null or terminal > @terminal or (terminal = @terminal and (createdAt, id) < (@createdAt, @id))
      order by terminal, createdAt desc, id desc limit @limit
    `).all({ issuer, tenantId, workflowId, limit, ...this.spaceViewer(), terminal: after?.terminal ?? null, createdAt: after?.createdAt ?? null, id: after?.id ?? null });
    return rows as (BrowserWorkflowRunSummary & { terminal: 0 | 1 })[];
  }

  /** 本地运行中心读取按活动状态和时间排序的轻量索引。 */
  listLocalCenterActivity(filter: WorkflowRunCenterFilter, limit: number, after?: WorkflowRunActivityPosition) {
    this.cleanupExpired();
    return this.storage.database.prepare(`
      with activity as (
        select r.id, r.workflow_id as workflowId, r.version_id as versionId, r.mode, r.status,
          r.created_at as createdAt, r.started_at as startedAt, r.finished_at as finishedAt, v.version, d.schedule_id as scheduleId,
          coalesce(nullif(json_extract(v.content_json, '$.metadata.name'), ''), w.name,
            json_extract(r.definition_json, '$.name'), r.workflow_id) as workflowName,
          case when r.status in ('succeeded', 'failed', 'cancelled') then 1 else 0 end as terminal
        from workflow_runs r
        left join workflow_schedule_dispatches d on d.run_id=r.id
        left join workflow_versions v on v.issuer=r.issuer and v.tenant_id=r.tenant_id and v.id=r.version_id
        left join workflow_drafts w on w.issuer=r.issuer and w.tenant_id=r.tenant_id and w.id=r.workflow_id
        where r.issuer='' and r.tenant_id=''
          and (w.id is not null or r.version_id is not null
            or (r.workflow_id not glob @agentTest and r.definition_json is not null))
          and (@workflowId is null or r.workflow_id=@workflowId)
          and (@mode is null or r.mode=@mode)
          and (@status is null or r.status=@status)
      )
      select * from activity
      where @terminal is null or terminal > @terminal or (terminal = @terminal and (createdAt, id) < (@createdAt, @id))
      order by terminal, createdAt desc, id desc limit @limit
    `).all({ workflowId: filter.workflowId ?? null, mode: filter.mode ?? null, status: filter.status ?? null, limit,
      agentTest: `${AGENT_TEST_WORKFLOW_PREFIX}*`,
      terminal: after?.terminal ?? null, createdAt: after?.createdAt ?? null, id: after?.id ?? null,
    }) as (Omit<WorkflowRunCenterItem, "versionId" | "startedAt" | "finishedAt" | "scheduleId"> & {
      scheduleId: string | null;
      versionId: string | null; startedAt: number | null; finishedAt: number | null; terminal: 0 | 1;
    })[];
  }

  /** 用稳定的 SQLite 行号分批核对活动记录，避免一个长期等待的运行占据所有刷新配额。 */
  listLocalRefreshCandidates(limit: number, after: number) {
    return this.storage.database.prepare(`
      select r.id, r.rowid as position from workflow_runs r
      where r.issuer='' and r.tenant_id='' and r.rowid>@after and r.status in ('queued','running','waiting')
        and (r.workflow_id not glob @agentTest or r.version_id is not null or exists (
          select 1 from workflow_drafts w where w.issuer=r.issuer and w.tenant_id=r.tenant_id and w.id=r.workflow_id
        ))
      order by r.rowid limit @limit
    `).all({ after, limit, agentTest: `${AGENT_TEST_WORKFLOW_PREFIX}*` }) as { id: string; position: number }[];
  }

  /** 扫描当前审批人有权读取的活动运行，同时拾取本地投影滞后的等待状态。 */
  listApprovalCandidates(limit: number, after?: WorkflowRunActivityPosition) {
    const { issuer, tenantId } = this.storage.tenantScope();
    return this.storage.database.prepare(`select workflow_runs.id,workflow_runs.workflow_id as workflowId,workflow_runs.created_at as createdAt,
        coalesce(nullif(trim(json_extract(v.content_json,'$.metadata.name')), ''), w.name, workflow_runs.workflow_id) as workflowName
      from workflow_runs
      left join workflow_versions v on v.issuer=workflow_runs.issuer and v.tenant_id=workflow_runs.tenant_id and v.id=workflow_runs.version_id
      left join workflow_drafts w on w.issuer=workflow_runs.issuer and w.tenant_id=workflow_runs.tenant_id and w.id=workflow_runs.workflow_id
      where workflow_runs.issuer=@issuer and workflow_runs.tenant_id=@tenantId and workflow_runs.initiated_by<>@viewer
        and workflow_runs.status in ('queued','running','waiting') and ${visibleInOrganization}
        and (@createdAt is null or (workflow_runs.created_at,workflow_runs.id)<(@createdAt,@id))
        and not exists (select 1 from agent_space_workflow_data d
          where d.issuer=workflow_runs.issuer and d.tenant_id=workflow_runs.tenant_id and d.run_id=workflow_runs.id and d.invalidated=1)
      order by workflow_runs.created_at desc,workflow_runs.id desc limit @limit`)
      .all({ issuer, tenantId, limit, ...this.spaceViewer(), createdAt: after?.createdAt ?? null, id: after?.id ?? null }) as
      { id: string; workflowId: string; createdAt: number; workflowName: string }[];
  }

  private spaceViewer() {
    const permissions = currentOrganizationAccess()?.permissions;
    return { viewer: this.storage.isTenantScoped ? requireTenantContext().subject : "",
      canReadSpace: Number(permissions?.includes("space.read") ?? false),
      canManageSpace: Number(permissions?.includes("space.manage") ?? false) };
  }

  saveEvent(event: WorkflowRuntimeEvent): boolean {
    assertWorkflowOutputBudget(event, WORKFLOW_OUTPUT_LIMITS.eventBytes);
    const { issuer, tenantId } = this.storage.tenantScope();
    this.cleanupExpired();
    return this.storage.database.transaction(() => {
      const inserted = this.storage.database.prepare(`
        insert or ignore into workflow_events(issuer, tenant_id, run_id, event_id, type, event_json, created_at)
        values (?, ?, ?, ?, ?, ?, ?)
      `).run(issuer, tenantId, event.runId, event.id, event.type, JSON.stringify(event), event.at);
      if (inserted.changes === 0) return false;
      if (event.type === "node.output" && event.delta !== undefined) return true;
      const current = this.getRun(event.runId);
      if (!current) return true;
      const newer = this.storage.database.prepare("select event_json from workflow_events where issuer = ? and tenant_id = ? and run_id = ? and event_id > ?")
        .all(issuer, tenantId, event.runId, event.id) as Array<{ event_json: string }>;
      const later = newer.map((row) => JSON.parse(row.event_json) as WorkflowRuntimeEvent);
      const runState = (item: WorkflowRuntimeEvent) => item.type === "run.status" || item.type === "run.waiting";
      if (runState(event) && (later.some(runState) || ["succeeded", "failed", "cancelled"].includes(current.status))) return true;
      if (event.type === "run.output" && later.some((item) => item.type === "run.output")) return true;
      // Runtime 已返回终态时，历史节点状态只归档，不覆盖权威快照。
      if (event.type === "node.status" && ["succeeded", "failed", "cancelled"].includes(current.status)) return true;
      let projected = applyWorkflowRuntimeEventToSnapshot(current, event);
      if (event.type === "node.status" || event.type === "node.output" || event.type === "node.input") {
        const nodeEvent = event;
        const sameNode = later.filter((item) => (item.type === "node.status" || item.type === "node.output" || item.type === "node.input") && item.nodeId === nodeEvent.nodeId);
        // 增量事件只保留给回放，较新的片段不能挡住迟到的最终输出。
        const sameField = sameNode.filter((item) => item.type === nodeEvent.type && (item.type !== "node.output" || item.delta === undefined));
        if (sameField.length > 0) projected = { ...projected, nodeRuns: current.nodeRuns };
        if (sameField.some((item) => (item.type === "node.status" || item.type === "node.output" || item.type === "node.input") && item.instanceId === nodeEvent.instanceId)) {
          projected = { ...projected, nodeInstances: current.nodeInstances, childRuns: current.childRuns };
        }
      }
      this.saveRun(projected);
      return true;
    })();
  }

  listEvents(runId: string, sinceId = 0): WorkflowRuntimeEvent[] {
    const { issuer, tenantId } = this.storage.tenantScope();
    this.cleanupExpired();
    const rows = this.storage.database.prepare("select event_json from workflow_events where issuer = ? and tenant_id = ? and run_id = ? and event_id > ? order by event_id")
      .all(issuer, tenantId, runId, sinceId) as Array<{ event_json: string }>;
    return rows.map((row) => JSON.parse(row.event_json) as WorkflowRuntimeEvent);
  }

  /** 按终态 retention 删除 BFF 的 run-scoped 快照投影、节点和事件。 */
  cleanupExpired(now = this.now(), terminalRetentionMs = this.terminalRetentionMs): string[] {
    const { issuer, tenantId } = this.storage.tenantScope();
    const rows = this.storage.database.prepare(`
      select id from workflow_runs
      where issuer = ? and tenant_id = ? and status in ('succeeded', 'failed', 'cancelled')
        and finished_at is not null
        and finished_at <= ?
      order by id
    `).all(issuer, tenantId, now - terminalRetentionMs) as Array<{ id: string }>;
    if (rows.length === 0) return [];
    this.storage.database.transaction(() => {
      const remove = this.storage.database.prepare("delete from workflow_runs where issuer = ? and tenant_id = ? and id = ?");
      for (const row of rows) remove.run(issuer, tenantId, row.id);
    })();
    return rows.map((row) => row.id);
  }

  private saveNode(runId: string, node: WorkflowNodeRunSnapshot): void {
    const { issuer, tenantId } = this.storage.tenantScope();
    this.storage.database.prepare(`
      insert into workflow_node_runs(issuer, tenant_id, run_id, node_id, status, attempt, input_json, output_json, error_json, started_at, finished_at, duration_ms)
      values (@issuer, @tenantId, @runId, @nodeId, @status, @attempt, @input, @output, @error, @startedAt, @finishedAt, @durationMs)
      on conflict(issuer, tenant_id, run_id, node_id) do update set
        status = excluded.status,
        attempt = excluded.attempt,
        input_json = excluded.input_json,
        output_json = excluded.output_json,
        error_json = excluded.error_json,
        started_at = excluded.started_at,
        finished_at = excluded.finished_at,
        duration_ms = excluded.duration_ms
    `).run({
      issuer,
      tenantId,
      runId,
      nodeId: node.nodeId,
      status: node.status,
      attempt: node.attempt,
      input: node.input === undefined ? null : JSON.stringify(node.input),
      output: node.output === undefined ? null : JSON.stringify(node.output),
      error: node.error === undefined ? null : JSON.stringify(node.error),
      startedAt: node.startedAt ?? null,
      finishedAt: node.finishedAt ?? null,
      durationMs: node.durationMs ?? null,
    });
  }
}
