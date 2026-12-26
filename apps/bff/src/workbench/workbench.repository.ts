import { rankWorkbenchSearch, type WorkbenchSearchHit, type WorkbenchSearchInput } from "@orbit/runtime-contracts";
import { hasLocalWorkspace } from "../agent-spaces/agent-space-catalog.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { requireOrganizationPermission } from "../identity/organization-authorization.js";
import { personalTenantId } from "../identity/organization-claims.js";
import { currentServiceTenant } from "@orbit/service-auth";
import { AgentSpaceAccess, AgentSpaceError } from "../agent-spaces/agent-space-access.js";
import { Inject, Injectable, Optional } from "@nestjs/common";
import type { WorkbenchFile, WorkbenchOperation, WorkbenchEvent, WorkbenchSession, WorkbenchTask, WorkbenchTurn, WorkbenchResource } from "@orbit/runtime-contracts";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { WorkbenchError } from "./workbench.errors.js";

type JsonRow = { content_json: string };
type PendingEvent<T = WorkbenchEvent> = T extends WorkbenchEvent ? Omit<T, "sessionId" | "sequence" | "at"> : never;
/** SQLite 读写与原子事务边界，不调用模型或产品领域 Service。 */
@Injectable()
export class WorkbenchRepository {
  private readonly recovering = new AsyncLocalStorage<string>();
  constructor(@Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase,
    @Optional() @Inject(AgentSpaceAccess) private readonly access?: AgentSpaceAccess) {}
  private get db() { return this.storage.database; }
  private get tenantId() {
    if (!this.storage.isTenantScoped) return "";
    const recovering = this.recovering.getStore();
    if (recovering) return recovering;
    const identity = currentServiceTenant();
    if (!identity) {
      throw new WorkbenchError("WORKBENCH_FORBIDDEN", "SaaS 主会话需要已验证的个人账号身份。", 403);
    }
    if (identity.tenantId === personalTenantId(identity.issuer, identity.subject)) return identity.tenantId;
    requireOrganizationPermission("space.read");
    // Organization history is private to its creator, including users who belong to multiple organizations.
    return `organization:${JSON.stringify([identity.issuer, identity.tenantId, identity.subject])}`;
  }
  transaction<T>(work: () => T): T { return this.db.transaction(work).immediate(); }
  /** 会话可绑定当前账号仍有读取权限的工作区。 */
  assertWorkspace(workspaceId?: string | null) {
    if (!workspaceId) return;
    if (this.storage.isTenantScoped) {
      try { this.access!.require(workspaceId, "read", this.tenantId.startsWith("organization:")); return; }
      catch (error) { if (!(error instanceof AgentSpaceError) || error.status !== 404) throw error; }
    } else if (hasLocalWorkspace(this.db, workspaceId)) return;
    throw new WorkbenchError("WORKBENCH_SPACE_NOT_FOUND", "工作区不存在。", 404);
  }
  private assertOwner(id: string) {
    if (this.storage.isTenantScoped && !this.db.prepare("select 1 from workbench_sessions where id=? and tenant_id=?").get(id, this.tenantId)) {
      throw new WorkbenchError("WORKBENCH_NOT_FOUND", "主会话不存在。", 404);
    }
  }
  create(session: WorkbenchSession) {
    this.db.prepare("insert into workbench_sessions(id,revision,lifecycle,content_json,created_at,updated_at,tenant_id) values (?,?,?,?,?,?,?)")
      .run(session.id, session.revision, session.lifecycle, JSON.stringify(session), session.createdAt, session.updatedAt, this.tenantId);
  }
  session(id: string, includeDeleted = false): WorkbenchSession {
    const row = this.db.prepare("select content_json from workbench_sessions where id=? and tenant_id=?").get(id, this.tenantId) as JsonRow | undefined;
    const value: WorkbenchSession | undefined = row ? JSON.parse(row.content_json) : undefined;
    if (!value || (!includeDeleted && value.lifecycle === "deleted")) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "主会话不存在。", 404);
    return value;
  }
  saveSession(session: WorkbenchSession) {
    const result = this.db.prepare("update workbench_sessions set revision=?,lifecycle=?,content_json=?,updated_at=? where id=? and revision=? and tenant_id=?")
      .run(session.revision, session.lifecycle, JSON.stringify(session), session.updatedAt, session.id, session.revision - 1, this.tenantId);
    if (result.changes !== 1) throw new WorkbenchError("WORKBENCH_CONFLICT", "主会话修订已变化，请刷新。", 409);
  }
  /** 逐行读取活跃会话元数据，避开回合和内存正文。 */
  searchSessionTitles(input: WorkbenchSearchInput) {
    const select = `select 'workbench' as kind, id, json_extract(content_json, '$.title') as title,
      json_extract(content_json, '$.workspaceId') as workspaceId, updated_at as updatedAt
      from workbench_sessions where tenant_id=? and lifecycle='active'`;
    const rows = input.targetId
      ? this.db.prepare(`${select} and id=?`).iterate(this.tenantId, input.targetId)
      : this.db.prepare(select).iterate(this.tenantId);
    return rankWorkbenchSearch(input, rows as Iterable<WorkbenchSearchHit>);
  }
  list(lifecycle: string, limit: number, anchor?: { id: string; updatedAt: number }) {
    const rows = anchor
      ? this.db.prepare("select content_json from workbench_sessions where tenant_id=? and lifecycle=? and (updated_at<? or (updated_at=? and id<?)) order by updated_at desc,id desc limit ?")
        .all(this.tenantId, lifecycle, anchor.updatedAt, anchor.updatedAt, anchor.id, limit)
      : this.db.prepare("select content_json from workbench_sessions where tenant_id=? and lifecycle=? order by updated_at desc,id desc limit ?").all(this.tenantId, lifecycle, limit);
    return (rows as JsonRow[]).map(row => JSON.parse(row.content_json) as WorkbenchSession);
  }
  turn(sessionId: string, id: string): WorkbenchTurn {
    this.assertOwner(sessionId);
    const row = this.db.prepare("select content_json from workbench_turns where session_id=? and id=?").get(sessionId, id) as JsonRow | undefined;
    if (!row) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "回合不存在或不属于该主会话。", 404);
    return JSON.parse(row.content_json) as WorkbenchTurn;
  }
  findTurn(sessionId: string, id: string) {
    this.assertOwner(sessionId);
    const row = this.db.prepare("select content_json from workbench_turns where session_id=? and id=?").get(sessionId, id) as JsonRow | undefined;
    return row ? JSON.parse(row.content_json) as WorkbenchTurn : undefined;
  }
  turns(sessionId: string, limit: number, before = Number.MAX_SAFE_INTEGER) {
    this.assertOwner(sessionId);
    const rows = this.db.prepare("select content_json from workbench_turns where session_id=? and ordinal<? order by ordinal desc limit ?").all(sessionId, before, limit) as JsonRow[];
    return rows.reverse().map(row => JSON.parse(row.content_json) as WorkbenchTurn);
  }
  turnCount(sessionId: string) {
    this.assertOwner(sessionId);
    return (this.db.prepare("select count(*) as total from workbench_turns where session_id=?").get(sessionId) as { total: number }).total;
  }
  saveTurn(turn: WorkbenchTurn) {
    this.assertOwner(turn.sessionId);
    this.db.prepare("insert into workbench_turns(session_id,id,ordinal,content_json) values (?,?,?,?) on conflict(session_id,id) do update set content_json=excluded.content_json")
      .run(turn.sessionId, turn.id, turn.ordinal, JSON.stringify(turn));
  }
  stagedFile(sessionId: string, digest: string, name: string) {
    const row = this.db.prepare("select content_json from workbench_files where session_id=? and digest=? and name=? and turn_id is null").get(sessionId, digest, name) as JsonRow | undefined;
    return row ? JSON.parse(row.content_json) as WorkbenchFile : undefined;
  }
  stageFile(sessionId: string, digest: string, file: WorkbenchFile) {
    this.db.prepare("insert into workbench_files(session_id,id,created_at,digest,name,content_json) values (?,?,?,?,?,?)")
      .run(sessionId, file.id, Date.now(), digest, file.name, JSON.stringify(file));
  }
  stagedFileCount(sessionId: string) {
    return this.db.prepare("select count(*) from workbench_files where session_id=? and turn_id is null").pluck().get(sessionId) as number;
  }
  removeExpiredFiles(before: number) {
    return this.db.prepare("delete from workbench_files where turn_id is null and created_at<? returning id").all(before) as { id: string }[];
  }
  messageFile(sessionId: string, id: string) {
    const row = this.db.prepare("select turn_id,created_at,content_json from workbench_files where session_id=? and id=?").get(sessionId, id) as (JsonRow & { turn_id: string | null; created_at: number }) | undefined;
    return row ? { turnId: row.turn_id, createdAt: row.created_at, file: JSON.parse(row.content_json) as WorkbenchFile } : undefined;
  }
  bindMessageFiles(sessionId: string, turnId: string, ids: string[]) {
    const bind = this.db.prepare("update workbench_files set turn_id=? where session_id=? and id=? and turn_id is null");
    for (const id of ids) bind.run(turnId, sessionId, id);
  }
  tasks(sessionId: string) {
    this.assertOwner(sessionId);
    return (this.db.prepare("select content_json from workbench_tasks where session_id=? order by rowid").all(sessionId) as JsonRow[]).map(row => JSON.parse(row.content_json) as WorkbenchTask);
  }
  saveTask(task: WorkbenchTask) {
    this.assertOwner(task.sessionId);
    this.db.prepare("insert into workbench_tasks(session_id,id,turn_id,content_json) values (?,?,?,?) on conflict(session_id,id) do update set turn_id=excluded.turn_id,content_json=excluded.content_json")
      .run(task.sessionId, task.id, task.turnId, JSON.stringify(task));
  }
  append(sessionId: string, event: PendingEvent) {
    const sequence = this.lastSequence(sessionId) + 1;
    const stored = { ...event, sessionId, sequence, at: Date.now() } as WorkbenchEvent;
    this.db.prepare("insert into workbench_events(session_id,sequence,content_json) values (?,?,?)").run(sessionId, sequence, JSON.stringify(stored));
    return stored;
  }
  lastSequence(sessionId: string) {
    this.assertOwner(sessionId);
    return (this.db.prepare("select coalesce(max(sequence),0) as value from workbench_events where session_id=?").get(sessionId) as { value: number }).value;
  }
  events(sessionId: string, after: number, limit: number) {
    this.assertOwner(sessionId);
    return (this.db.prepare("select content_json from workbench_events where session_id=? and sequence>? order by sequence limit ?").all(sessionId, after, limit) as JsonRow[])
      .map(row => JSON.parse(row.content_json) as WorkbenchEvent);
  }
  resources(sessionId: string) {
    this.assertOwner(sessionId);
    const rows = this.db.prepare("select content_json from workbench_events where session_id=? and json_extract(content_json,'$.type')='resource.linked' order by sequence").all(sessionId) as JsonRow[];
    const resources = new Map<string, WorkbenchResource>();
    for (const row of rows) {
      const event = JSON.parse(row.content_json) as Extract<WorkbenchEvent, { type: "resource.linked" }>;
      resources.set(`${event.resource.type}:${event.resource.id}`, event.resource);
    }
    return [...resources.values()];
  }
  operations(sessionId: string): WorkbenchOperation[] {
    this.assertOwner(sessionId);
    return (this.db.prepare("select content_json from workbench_operations where session_id=? order by rowid").all(sessionId) as JsonRow[]).map(row => JSON.parse(row.content_json));
  }
  /** 读取当前历史页所属的操作，结果按原始执行顺序返回。 */
  operationsForTurns(sessionId: string, turnIds: string[]): WorkbenchOperation[] {
    if (!turnIds.length) return [];
    const placeholders = turnIds.map(() => "?").join(",");
    return (this.db.prepare(`select content_json from workbench_operations where session_id=? and turn_id in (${placeholders}) order by rowid`)
      .all(sessionId, ...turnIds) as JsonRow[]).map(row => JSON.parse(row.content_json));
  }
  saveOperation(operation: WorkbenchOperation) {
    this.assertOwner(operation.sessionId);
    this.db.prepare("insert into workbench_operations(session_id,id,turn_id,content_json) values (?,?,?,?) on conflict(session_id,id) do update set content_json=excluded.content_json")
      .run(operation.sessionId, operation.id, operation.turnId, JSON.stringify(operation));
  }
  unfinishedOperations(): WorkbenchOperation[] {
    return (this.db.prepare("select o.content_json from workbench_operations o join workbench_sessions s on s.id=o.session_id where s.tenant_id=? and json_extract(o.content_json,'$.status') in ('pending','running')").all(this.tenantId) as JsonRow[]).map(row => JSON.parse(row.content_json));
  }
  /** 启动恢复按部署隔离，并以记录的归属处理各自回合。 */
  recoverInterrupted(recover: (turn: WorkbenchTurn) => void) {
    const rows = this.db.prepare(`select t.content_json,s.tenant_id from workbench_turns t
      join workbench_sessions s on s.id=t.session_id where (s.tenant_id<>'')=? and json_extract(t.content_json,'$.status')='running'`)
      .all(Number(this.storage.isTenantScoped)) as (JsonRow & { tenant_id: string })[];
    for (const row of rows) this.recovering.run(row.tenant_id, () => recover(JSON.parse(row.content_json)));
    return rows.length;
  }
}
