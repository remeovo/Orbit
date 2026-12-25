import type { WorkflowRunSnapshot } from "@orbit/workflow-core";

/** 有界运行列表使用的字段。明细由单条运行接口按需返回。 */
export type WorkflowRunCenterItem = Pick<WorkflowRunSnapshot, "id" | "workflowId" | "versionId" | "mode" | "status" | "createdAt" | "startedAt" | "finishedAt"> & {
  workflowName: string;
  version: number | null;
  scheduleId?: string;
};

/** 运行中心可组合的筛选条件。 */
export type WorkflowRunCenterFilter = {
  workflowId?: string;
  mode?: WorkflowRunSnapshot["mode"];
  status?: WorkflowRunSnapshot["status"];
};

/** 本地工作台跨 Workflow 的一页结果。 */
export type WorkflowRunCenterPage = {
  items: WorkflowRunCenterItem[];
  nextCursor?: string;
  statusRefreshIncomplete?: boolean;
};
