import { hasLocalWorkspace } from "../agent-spaces/agent-space-catalog.js";
import { Inject, Injectable } from "@nestjs/common";
import type { WorkbenchOperation, WorkbenchEvent, WorkbenchSession, WorkbenchTask, WorkbenchTurn, WorkbenchResource } from "@orbit/runtime-contracts";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { WorkbenchError } from "./workbench.errors.js";

type JsonRow = { content_json: string };
type PendingEvent<T = WorkbenchEvent> = T extends WorkbenchEvent ? Omit<T, "sessionId" | "sequence" | "at"> : never;
/** SQLite 读写与原子事务边界，不调用模型或产品领域 Service。 */
@Injectable()
export class WorkbenchRepository {
  constructor(@Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase) {}
  private get db() {
    if (this.storage.isTenantScoped) throw new WorkbenchError("WORKBENCH_UNAVAILABLE", "主助手尚未向共享 SaaS 开放。", 403);
    return this.storage.database;
  }
  transaction<T>(work: () => T): T { return this.db.transaction(work).immediate(); }
  /** 主会话仅可绑定当前本地账号的工作区。 */
  assertWorkspace(workspaceId?: string | null) {
    if (workspaceId && !hasLocalWorkspace(this.db, workspaceId)) throw new WorkbenchError("WORKBENCH_SPACE_NOT_FOUND", "工作区不存在。", 404);
  }
  create(session: WorkbenchSession) {
    this.db.prepare("insert into workbench_sessions(id,revision,lifecycle,content_json,created_at,updated_at) values (?,?,?,?,?,?)")
      .run(session.id, session.revision, session.lifecycle, JSON.stringify(session), session.createdAt, session.updatedAt);
  }
  session(id: string, includeDeleted = false): WorkbenchSession {
    const row = this.db.prepare("select content_json from workbench_sessions where id=?").get(id) as JsonRow | undefined;
    const value: WorkbenchSession | undefined = row ? JSON.parse(row.content_json) : undefined;
    if (!value || (!includeDeleted && value.lifecycle === "deleted")) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "主会话不存在。", 404);
    return value;
  }
  saveSession(session: WorkbenchSession) {
    const result = this.db.prepare("update workbench_sessions set revision=?,lifecycle=?,content_json=?,updated_at=? where id=? and revision=?")
      .run(session.revision, session.lifecycle, JSON.stringify(session), session.updatedAt, session.id, session.revision - 1);
    if (result.changes !== 1) throw new WorkbenchError("WORKBENCH_CONFLICT", "主会话修订已变化，请刷新。", 409);
  }
  list(lifecycle: string, limit: number, anchor?: { id: string; updatedAt: number }) {
    const rows = anchor
      ? this.db.prepare("select content_json from workbench_sessions where lifecycle=? and (updated_at<? or (updated_at=? and id<?)) order by updated_at desc,id desc limit ?")
        .all(lifecycle, anchor.updatedAt, anchor.updatedAt, anchor.id, limit)
      : this.db.prepare("select content_json from workbench_sessions where lifecycle=? order by updated_at desc,id desc limit ?").all(lifecycle, limit);
    return (rows as JsonRow[]).map(row => JSON.parse(row.content_json) as WorkbenchSession);
  }
  turn(sessionId: string, id: string): WorkbenchTurn {
    const row = this.db.prepare("select content_json from workbench_turns where session_id=? and id=?").get(sessionId, id) as JsonRow | undefined;
    if (!row) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "回合不存在或不属于该主会话。", 404);
    return JSON.parse(row.content_json) as WorkbenchTurn;
  }
  findTurn(sessionId: string, id: string) {
    const row = this.db.prepare("select content_json from workbench_turns where session_id=? and id=?").get(sessionId, id) as JsonRow | undefined;
    return row ? JSON.parse(row.content_json) as WorkbenchTurn : undefined;
  }
  turns(sessionId: string, limit: number, before = Number.MAX_SAFE_INTEGER) {
    const rows = this.db.prepare("select content_json from workbench_turns where session_id=? and ordinal<? order by ordinal desc limit ?").all(sessionId, before, limit) as JsonRow[];
    return rows.reverse().map(row => JSON.parse(row.content_json) as WorkbenchTurn);
  }
  turnCount(sessionId: string) {
    return (this.db.prepare("select count(*) as total from workbench_turns where session_id=?").get(sessionId) as { total: number }).total;
  }
  saveTurn(turn: WorkbenchTurn) {
    this.db.prepare("insert into workbench_turns(session_id,id,ordinal,content_json) values (?,?,?,?) on conflict(session_id,id) do update set content_json=excluded.content_json")
      .run(turn.sessionId, turn.id, turn.ordinal, JSON.stringify(turn));
  }
  tasks(sessionId: string) {
    return (this.db.prepare("select content_json from workbench_tasks where session_id=? order by rowid").all(sessionId) as JsonRow[]).map(row => JSON.parse(row.content_json) as WorkbenchTask);
  }
  saveTask(task: WorkbenchTask) {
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
    return (this.db.prepare("select coalesce(max(sequence),0) as value from workbench_events where session_id=?").get(sessionId) as { value: number }).value;
  }
  events(sessionId: string, after: number, limit: number) {
    return (this.db.prepare("select content_json from workbench_events where session_id=? and sequence>? order by sequence limit ?").all(sessionId, after, limit) as JsonRow[])
      .map(row => JSON.parse(row.content_json) as WorkbenchEvent);
  }
  resources(sessionId: string) {
    const rows = this.db.prepare("select content_json from workbench_events where session_id=? and json_extract(content_json,'$.type')='resource.linked' order by sequence").all(sessionId) as JsonRow[];
    const resources = new Map<string, WorkbenchResource>();
    for (const row of rows) {
      const event = JSON.parse(row.content_json) as Extract<WorkbenchEvent, { type: "resource.linked" }>;
      resources.set(`${event.resource.type}:${event.resource.id}`, event.resource);
    }
    return [...resources.values()];
  }
  operations(sessionId: string): WorkbenchOperation[] {
    return (this.db.prepare("select content_json from workbench_operations where session_id=? order by rowid").all(sessionId) as JsonRow[]).map(row => JSON.parse(row.content_json));
  }
  saveOperation(operation: WorkbenchOperation) {
    this.db.prepare("insert into workbench_operations(session_id,id,turn_id,content_json) values (?,?,?,?) on conflict(session_id,id) do update set content_json=excluded.content_json")
      .run(operation.sessionId, operation.id, operation.turnId, JSON.stringify(operation));
  }
  unfinishedOperations(): WorkbenchOperation[] {
    return (this.db.prepare("select content_json from workbench_operations where json_extract(content_json,'$.status') in ('pending','running')").all() as JsonRow[]).map(row => JSON.parse(row.content_json));
  }
  interruptedCandidates() {
    return (this.db.prepare("select content_json from workbench_turns where json_extract(content_json,'$.status')='running'").all() as JsonRow[])
      .map(row => JSON.parse(row.content_json) as WorkbenchTurn);
  }
}
