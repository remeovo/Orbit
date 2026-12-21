import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { AgentSpaceFile } from "@orbit/runtime-contracts";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { AgentSpaceAccess, AgentSpaceError } from "./agent-space-access.js";
import { invalidateSpaceWorkflowData } from "./space-workflow-invalidation.js";
import { spaceCsv, spaceFileName } from "./agent-space-input.js";

type Scope = ReturnType<AgentSpaceAccess["require"]>;
type FileRow = Omit<AgentSpaceFile, "trashed" | "workflowRunId"> & { trashed: number; workflowRunId: string | null };
const fileFields = "id,name,length(csv) as size,trashed,run_id as runId,workflow_run_id as workflowRunId";

/** 空间文件仅使用服务生成的 ID，正文与空间业务数据随 SQLite 一并恢复。 */
@Injectable()
export class AgentSpaceFiles {
  constructor(@Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase, @Inject(AgentSpaceAccess) private readonly access: AgentSpaceAccess) {}

  list(scope: Scope): AgentSpaceFile[] {
    const rows = this.storage.database.prepare(
      `select ${fileFields} from agent_space_files where issuer=? and space_id=? order by rowid desc`,
    ).all(scope.actor.issuer, scope.id) as FileRow[];
    return rows.map(({ trashed, workflowRunId, ...row }) => ({ ...row, trashed: !!trashed, ...(workflowRunId ? { workflowRunId } : {}) }));
  }

  /** 读取产物元数据，包括已移到回收站的状态。 */
  metadata(scope: Scope, fileId: string): AgentSpaceFile | undefined {
    const row = this.storage.database.prepare(`select ${fileFields} from agent_space_files where issuer=? and space_id=? and id=?`)
      .get(scope.actor.issuer, scope.id, fileId) as FileRow | undefined;
    if (!row) return;
    const { trashed, workflowRunId, ...fields } = row;
    return { ...fields, trashed: !!trashed, ...(workflowRunId ? { workflowRunId } : {}) };
  }

  read(scope: Scope, fileId: string) {
    const row = this.storage.database.prepare(
      "select name,csv,run_id as runId,workflow_run_id as workflowRunId from agent_space_files where issuer=? and space_id=? and id=? and trashed=0",
    ).get(scope.actor.issuer, scope.id, fileId) as { name: string; csv: Buffer; runId: string | null; workflowRunId: string | null } | undefined;
    if (!row) throw new AgentSpaceError(404, "SPACE_FILE_NOT_FOUND", "文件不存在或已移到回收站。");
    return row;
  }

  upload(id: string, input: Record<string, unknown>, organization = false) {
    const scope = this.access.require(id, "edit", organization);
    return this.storage.database.transaction(() => this.add(scope, spaceFileName(input.name), spaceCsv(input.csv), null)).immediate();
  }

  add(scope: Pick<Scope, "id" | "actor">, name: string, csv: Buffer, runId: string | null, workflowRunId?: string): AgentSpaceFile {
    const db = this.storage.database;
    const count = db.prepare("select count(*) from agent_space_files where issuer=? and space_id=?").pluck().get(scope.actor.issuer, scope.id) as number;
    if (count >= 100) throw new AgentSpaceError(429, "SPACE_FILE_COUNT_LIMIT", "空间文件已达 100 份（含回收站）。");
    const id = randomUUID();
    db.prepare("insert into agent_space_files(issuer,space_id,id,name,csv,run_id,changed_by,workflow_run_id) values (?,?,?,?,?,?,?,?)")
      .run(scope.actor.issuer, scope.id, id, name, csv, runId, scope.actor.subject, workflowRunId ?? null);
    return { id, name, size: csv.length, trashed: false, runId, ...(workflowRunId ? { workflowRunId } : {}) };
  }

  setTrashed(scope: Scope, fileId: string, trashed: boolean) {
    const db = this.storage.database;
    db.transaction(() => {
      const { changes } = db.prepare("update agent_space_files set trashed=?,changed_by=? where issuer=? and space_id=? and id=? and trashed=?")
        .run(Number(trashed), scope.actor.subject, scope.actor.issuer, scope.id, fileId, Number(!trashed));
      if (!changes) throw new AgentSpaceError(409, "SPACE_FILE_STATE_CHANGED", "文件状态已经变化，请刷新。");
      if (trashed && scope.organizationId) invalidateSpaceWorkflowData(db, scope.actor.issuer, scope.id);
    }).immediate();
  }
}
