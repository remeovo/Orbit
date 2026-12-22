import { Inject, Injectable } from "@nestjs/common";
import { SPACE_WORKFLOW_FILES_INPUT, type BrowserWorkflowRun, type SpaceWorkflowRunSelection } from "@orbit/runtime-contracts";
import { assertWorkflowInputBudget, isTerminalWorkflowRunStatus, type WorkflowRunSnapshot, WorkflowResourceLimitError } from "@orbit/workflow-core";
import type { TenantContext } from "../identity/tenant-context.js";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { WorkflowRunControlError } from "../workflow-runs/workflow-runs.errors.js";
import { AgentSpaceAccess, AgentSpaceError } from "./agent-space-access.js";
import { AgentSpaceFiles } from "./agent-space-files.js";
import { spaceCsv, spaceFileName } from "./agent-space-input.js";

/** 服务端绑定的文件运行归属，客户端只能提交文件 ID 和输出文件名。 */
export type SpaceWorkflowDataSelection = { spaceId: string; versionId: string; fileIds: string[]; outputName?: string };
type RunData = { spaceId: string; inputIds: string; outputName: string | null; outputId: string | null; subject: string; artifactError: string | null; invalidated: 0 | 1; reconciled: 0 | 1 };
type PendingRun = TenantContext & { id: string; workflowId: string };

/** 管理 Workflow 文件引用、运行可见性和幂等 CSV 回写。 */
@Injectable()
export class SpaceWorkflowData {
  constructor(@Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase,
    @Inject(AgentSpaceAccess) private readonly access: AgentSpaceAccess,
    @Inject(AgentSpaceFiles) private readonly files: AgentSpaceFiles) {}

  /** 对话接收前解析引用，原始 CSV 仅放入可信 Runtime 输入。 */
  prepare(spaceId: string, selection: SpaceWorkflowRunSelection) {
    const { fileIds = [], outputName, versionId } = selection;
    if (!fileIds.length && outputName === undefined) return { inputs: selection.inputs };
    const scope = this.access.require(spaceId, "run", true);
    const inputs = { ...selection.inputs, ...(fileIds.length ? { [SPACE_WORKFLOW_FILES_INPUT]: fileIds.map(id => {
      const { name, csv } = this.files.read(scope, id);
      return { id, name, csv: csv.toString("utf8") };
    }) } : {}) };
    try { assertWorkflowInputBudget(inputs); }
    catch (error) {
      if (!(error instanceof WorkflowResourceLimitError)) throw error;
      throw new AgentSpaceError(error.statusCode, error.code, "Workflow 参数和所选文件的总大小超过输入限制。");
    }
    return { inputs, data: { spaceId, versionId, fileIds, ...(outputName === undefined ? {} : { outputName: spaceFileName(outputName) }) } };
  }

  /** 与运行归属索引同事务预留文件权限及产物位置。 */
  register(runId: string, selection: SpaceWorkflowDataSelection) {
    const { spaceId, versionId, fileIds, outputName } = selection;
    const scope = this.access.require(spaceId, "run", true);
    const { actor: { issuer, tenantId, subject }, role } = scope;
    const db = this.storage.database;
    if (!db.prepare("select 1 from agent_space_workflows where issuer=? and tenant_id=? and space_id=? and version_id=?")
      .get(issuer, tenantId, spaceId, versionId)) throw new AgentSpaceError(404, "SPACE_WORKFLOW_NOT_FOUND", "此 Workflow 发布版本尚未加入当前空间。");
    for (const id of fileIds) this.files.read(scope, id);
    db.prepare(`insert into agent_space_workflow_data(issuer,tenant_id,run_id,space_id,version_id,subject,input_ids,output_name,requires_runner,next_check_at)
      values (?,?,?,?,?,?,?,?,?,?)`).run(issuer, tenantId, runId, spaceId, versionId, subject, JSON.stringify(fileIds), outputName ?? null, Number(role === "runner"), Date.now() + 5_000);
  }

  /** Runtime 明确拒绝启动时一并清理预留的空间记录。 */
  discard(runId: string) {
    const { issuer, tenantId } = this.storage.tenantScope();
    this.storage.database.prepare("delete from agent_space_workflow_data where issuer=? and tenant_id=? and run_id=? and reconciled=0")
      .run(issuer, tenantId, runId);
  }

  /** 所有快照和事件入口都用当前空间角色判断可见性。 */
  read(runId: string) {
    const row = this.find(runId);
    if (!row) return;
    try { return { row, scope: this.access.require(row.spaceId, "read", true) }; }
    catch (error) {
      if (!(error instanceof AgentSpaceError)) throw error;
      throw new WorkflowRunControlError(404, "WORKFLOW_RUN_NOT_FOUND", "Workflow 运行不存在。");
    }
  }

  /** 回收或撤权后可以取消，但不能继续使用已封存的输入。 */
  assertActive(runId: string) {
    if (this.read(runId)?.row.invalidated) {
      throw new WorkflowRunControlError(409, "SPACE_WORKFLOW_DATA_REVOKED", "空间授权、绑定或文件已变化，无法继续该运行。");
    }
  }

  /** 调度器只认 SQLite 中已建立归属的运行，跨进程以事务租约分配批次。 */
  claimPending(now = Date.now()): PendingRun[] {
    const db = this.storage.database;
    return db.transaction(() => {
      const rows = db.prepare(`select d.issuer,d.tenant_id as tenantId,d.subject,d.run_id as id,r.workflow_id as workflowId
        from agent_space_workflow_data d join workflow_runs r on r.issuer=d.issuer and r.tenant_id=d.tenant_id and r.id=d.run_id
        where d.reconciled=0 and d.next_check_at<=? and (d.output_name is not null or d.invalidated=1)
        order by d.next_check_at limit 10`).all(now) as PendingRun[];
      const delay = db.prepare("update agent_space_workflow_data set next_check_at=? where issuer=? and tenant_id=? and run_id=?");
      for (const row of rows) delay.run(now + 15_000, row.issuer, row.tenantId, row.id);
      return rows;
    }).immediate();
  }

  private find(runId: string) {
    if (!this.storage.isTenantScoped) return;
    const { issuer, tenantId } = this.storage.tenantScope();
    return this.storage.database.prepare(`select space_id as spaceId,input_ids as inputIds,output_name as outputName,output_id as outputId,
      subject,invalidated,reconciled,artifact_error as artifactError from agent_space_workflow_data
      where issuer=? and tenant_id=? and run_id=?`).get(issuer, tenantId, runId) as RunData | undefined;
  }

  /** 调度器可回收已封存的活跃运行。普通审批仍由签名会话控制。 */
  shouldCancel(runId: string) { return this.find(runId)?.invalidated === 1; }

  /** 与空间权限变更串行提交终态产物，且以原发起人为作者。 */
  recordOutcome(run: WorkflowRunSnapshot) {
    if (!isTerminalWorkflowRunStatus(run.status) || !this.find(run.id)) return;
    const db = this.storage.database;
    const { issuer, tenantId } = this.storage.tenantScope();
    db.transaction(() => {
      const row = this.find(run.id);
      if (!row || row.reconciled) return;
      let outputId: string | null = null;
      let artifactError: string | null = null;
      if (!row.invalidated && row.outputName && run.status === "succeeded") {
        try {
          const csv = spaceCsv(run.output?.csv);
          const actor = { issuer, tenantId, subject: row.subject };
          outputId = this.files.add({ id: row.spaceId, actor }, row.outputName, csv, null, run.id).id;
        } catch (error) {
          if (!(error instanceof AgentSpaceError)) throw error;
          artifactError = error.code === "SPACE_CSV_INVALID" ? "Workflow 最终输出的 csv 字段需要是非空的 UTF-8 CSV 文本。" : error.message;
        }
      }
      db.prepare("update agent_space_workflow_data set reconciled=1,output_id=?,artifact_error=? where issuer=? and tenant_id=? and run_id=?")
        .run(outputId, artifactError, issuer, tenantId, run.id);
    }).immediate();
  }

  /** 读取运行时补收权威终态，并按当前空间授权投影。 */
  project(run: WorkflowRunSnapshot): WorkflowRunSnapshot & Pick<BrowserWorkflowRun, "spaceWorkflow"> {
    if (!this.read(run.id)) return run;
    this.recordOutcome(run);
    const { row, scope } = this.read(run.id)!;
    const spaceWorkflow: NonNullable<BrowserWorkflowRun["spaceWorkflow"]> = { spaceId: scope.id, invalidated: Boolean(row.invalidated) };
    if (row.invalidated) return {
      id: run.id, workflowId: run.workflowId, versionId: run.versionId, mode: run.mode, status: run.status,
      createdAt: run.createdAt, startedAt: run.startedAt, finishedAt: run.finishedAt, inputs: {}, nodeRuns: {}, spaceWorkflow,
    };
    if (run.status === "succeeded") {
      spaceWorkflow.inputFileIds = JSON.parse(row.inputIds);
      if (row.outputName) spaceWorkflow.requestedOutputName = row.outputName;
    }
    if (row.outputId) spaceWorkflow.artifact = this.files.metadata(scope, row.outputId);
    if (row.artifactError) spaceWorkflow.artifactError = row.artifactError;
    return { ...run, spaceWorkflow };
  }
}
