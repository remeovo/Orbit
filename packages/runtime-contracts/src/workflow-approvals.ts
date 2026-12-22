/** 当前账号可处理的审批摘要，审批表单从现有运行详情加载。 */
export interface BrowserWorkflowApproval {
  id: string;
  workflowId: string;
  workflowName: string;
  createdAt: number;
  deadline: number;
}

/** 游标基于扫描过的运行候选，当前页可能没有已确认的审批。 */
export interface BrowserWorkflowApprovalPage {
  items: BrowserWorkflowApproval[];
  nextCursor?: string;
  statusRefreshIncomplete?: boolean;
}
