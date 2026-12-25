import type { WorkbenchSearchInput, WorkbenchSearchPage } from "@orbit/runtime-contracts";
import type { WorkflowDraft, WorkflowVersion } from "@orbit/workflow-core";
import type { WorkflowTemplate, WorkflowVersionSummary } from "./workflows.types.js";

export type PublishVersionRecord = Omit<WorkflowVersion, "id" | "version">;

/** Workflow 持久化边界；业务规则由 service 处理，驱动实现只负责事务与数据映射。 */
export interface WorkflowsRepository {
  listDrafts(): WorkflowDraft[];
  searchNames(input: WorkbenchSearchInput): WorkbenchSearchPage;
  getDraft(id: string): WorkflowDraft | null;
  createDraft(draft: WorkflowDraft): WorkflowDraft;
  updateDraft(id: string, expectedRevision: number, draft: WorkflowDraft): WorkflowDraft;
  deleteDraft(id: string, expectedRevision?: number): boolean;
  /** 在同一发布事务中再次比较用户确认的草稿修订，防止异步预检期间发生更新。 */
  publishVersion(version: PublishVersionRecord, expectedRevision?: number): WorkflowVersion;
  listVersions(workflowId: string): WorkflowVersionSummary[];
  getVersion(workflowId: string, versionId: string): WorkflowVersion | null;
  getVersionById(versionId: string): WorkflowVersion | null;
  createTemplate(template: WorkflowTemplate): WorkflowTemplate;
  listTemplates(): WorkflowTemplate[];
  getTemplate(id: string, version?: number): WorkflowTemplate | null;
  deleteTemplate(id: string): boolean;
}

/** Workflow 持久化注入标识，由 Workflow 模块提供并向运行控制导出。 */
export const WORKFLOWS_REPOSITORY = Symbol("WORKFLOWS_REPOSITORY");
