import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { WorkflowRegressionConfiguration, WorkflowRegressionResult } from "@orbit/workflow-core";
import { WorkflowDatabase } from "../storage/workflow-database.js";

type RegressionRow = { suite_id: string; text: string; baseline_version_id: string | null; result_json: string | null };

/** 回归配置、执行批次身份与服务端判定的 SQLite 存储。 */
@Injectable()
export class WorkflowRegressionRepository {
  constructor(@Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase) {}

  get(workflowId: string): WorkflowRegressionConfiguration | null {
    const { issuer, tenantId } = this.storage.tenantScope();
    const row = this.storage.database.prepare(`select suite_id, text, baseline_version_id, result_json from workflow_regressions
      where issuer=? and tenant_id=? and workflow_id=?`).get(issuer, tenantId, workflowId) as RegressionRow | undefined;
    return row ? {
      suiteId: row.suite_id,
      text: row.text,
      ...(row.baseline_version_id && { baselineVersionId: row.baseline_version_id }),
      ...(row.result_json && { result: JSON.parse(row.result_json) as WorkflowRegressionResult }),
    } : null;
  }

  save(workflowId: string, text: string, baselineVersionId?: string): void {
    const { issuer, tenantId } = this.storage.tenantScope();
    this.storage.database.prepare(`insert into workflow_regressions (issuer, tenant_id, workflow_id, suite_id, text, baseline_version_id)
      values (?,?,?,?,?,?) on conflict(issuer,tenant_id,workflow_id) do update set
      suite_id=excluded.suite_id, text=excluded.text, baseline_version_id=excluded.baseline_version_id, attempt_id=null, result_json=null
      where text is not excluded.text or baseline_version_id is not excluded.baseline_version_id`)
      .run(issuer, tenantId, workflowId, randomUUID(), text, baselineVersionId ?? null);
  }

  begin(workflowId: string, attemptId: string): void {
    const { issuer, tenantId } = this.storage.tenantScope();
    this.storage.database.prepare(`update workflow_regressions set attempt_id=?, result_json=null
      where issuer=? and tenant_id=? and workflow_id=?`).run(attemptId, issuer, tenantId, workflowId);
  }

  /** 写入时同时核对批次与草稿修订，禁止草稿或配置变更后的旧回归签发通过。 */
  finish(workflowId: string, attemptId: string, result: WorkflowRegressionResult): boolean {
    const { issuer, tenantId } = this.storage.tenantScope();
    return this.storage.database.prepare(`update workflow_regressions set attempt_id=null, result_json=@result
      where issuer=@issuer and tenant_id=@tenantId and workflow_id=@workflowId and attempt_id=@attemptId
      and exists (select 1 from workflow_drafts where issuer=@issuer and tenant_id=@tenantId and id=@workflowId and revision=@revision)`)
      .run({ issuer, tenantId, workflowId, attemptId, result: JSON.stringify(result), revision: result.revision }).changes === 1;
  }
}
