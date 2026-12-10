import type { WorkflowDraft } from "@orbit/workflow-core";

/** Workflow 领域可映射为 HTTP 错误的基类。 */
export class WorkflowDomainError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number,
    readonly metadata: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** 请求的 Workflow 资源不存在。 */
export class WorkflowNotFoundError extends WorkflowDomainError {
  constructor(resource: string, id: string) {
    super("WORKFLOW_NOT_FOUND", `${resource} ${id} 不存在。`, 404, { resource, id });
  }
}

/** 草稿 revision 已过期，客户端必须显式解决冲突。 */
export class WorkflowRevisionConflictError extends WorkflowDomainError {
  constructor(readonly current: WorkflowDraft) {
    super("WORKFLOW_REVISION_CONFLICT", `草稿已更新到 revision ${current.revision}，请重新加载或合并后再保存。`, 409, {
      currentRevision: current.revision,
      current,
    });
  }
}

/** 输入或发布前校验失败。 */
export class WorkflowValidationError extends WorkflowDomainError {
  constructor(message: string, metadata: Record<string, unknown> = {}) {
    super("WORKFLOW_VALIDATION_FAILED", message, 400, metadata);
  }
}

/** SQLite 打开、完整性检查或恢复失败。 */
export class WorkflowStorageError extends WorkflowDomainError {
  constructor(message: string, metadata: Record<string, unknown> = {}) {
    super("WORKFLOW_STORAGE_FAILED", message, 503, metadata);
  }
}
