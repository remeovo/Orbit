import type { WorkflowDiagnostic, WorkflowEdge, WorkflowNode } from "@orbit/workflow-core";

type AttachmentMetadata = {
  id: string; sessionId: string; name: string; bytes: number; sha256: string;
  createdAt: number; expiresAt: number; importedAt?: number;
};

/** 主会话附件的公开元信息。原 JSON 留在 BFF。 */
export type WorkbenchAttachment = AttachmentMetadata & (
  | { kind: "skill"; skillId: string; version: string; skillName: string; description: string }
  | { kind: "workflow"; workflowName: string }
);

/** 右侧导入预览只包含图结构和当前发布诊断，不返回节点配置。 */
export type WorkbenchWorkflowImportPreview = {
  attachment: Extract<WorkbenchAttachment, { kind: "workflow" }>;
  summary: string;
  nodes: Pick<WorkflowNode, "id" | "type" | "label">[];
  edges: Pick<WorkflowEdge, "id" | "source" | "target">[];
  diagnostics: WorkflowDiagnostic[];
  publishable: boolean;
  workflowId?: string;
};

/** JSON 附件共用单份、单会话和持久化总量限制。 */
export const WORKBENCH_ATTACHMENT_LIMITS = Object.freeze({ maxBytes: 512 * 1024, maxPerSession: 8, maxTotal: 100, ttlMs: 24 * 60 * 60 * 1000 });
