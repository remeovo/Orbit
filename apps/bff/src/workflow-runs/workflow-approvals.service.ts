import { Inject, Injectable } from "@nestjs/common";
import type { BrowserWorkflowApprovalPage } from "@orbit/runtime-contracts";
import { OrganizationOperationsService } from "../identity/organization-operations.service.js";
import { SqliteWorkflowRunsRepository } from "./sqlite-workflow-runs.repository.js";
import { parseWorkflowRunPagination, workflowRunActivityCursor } from "./workflow-run-pagination.js";
import { WorkflowRunControlError } from "./workflow-runs.errors.js";
import { WorkflowRunsService } from "./workflow-runs.service.js";

const pageSize = 10;

/** 用租户运行索引查找候选，只有 Runtime 确认当前等待审批才返回。 */
@Injectable()
export class WorkflowApprovalsService {
  constructor(@Inject(OrganizationOperationsService) private readonly operations: OrganizationOperationsService,
    @Inject(SqliteWorkflowRunsRepository) private readonly repository: SqliteWorkflowRunsRepository,
    @Inject(WorkflowRunsService) private readonly runs: WorkflowRunsService) {}

  async list(cursor: unknown): Promise<BrowserWorkflowApprovalPage> {
    const actor = this.operations.require("workflow.approve");
    this.operations.require("workflow.read");
    if (!actor) throw new WorkflowRunControlError(403, "ORGANIZATION_PERMISSION_DENIED", "请在组织工作台查看审批待办。");
    const { after } = parseWorkflowRunPagination(undefined, cursor);
    const candidates = this.repository.listApprovalCandidates(pageSize + 1, after);
    const page = candidates.slice(0, pageSize);
    const signal = AbortSignal.timeout(2_000);
    let statusRefreshIncomplete = false;
    const items = await Promise.all(page.map(async item => {
      try {
        const run = await this.runs.get(item.id, signal);
        const waiting = run.waiting?.waiting;
        if (run.status === "queued" && run.error) statusRefreshIncomplete = true;
        if (run.status !== "waiting" || waiting?.kind !== "approval" || waiting.deadline <= Date.now()
          || !run.initiatedBy || run.initiatedBy === actor.subject || run.spaceWorkflow?.invalidated) return;
        return { ...item, deadline: waiting.deadline };
      } catch (error) {
        if (error instanceof WorkflowRunControlError && error.statusCode === 404) return;
        if (signal.aborted || error instanceof WorkflowRunControlError && (error.statusCode >= 500 || error.statusCode === 429)) {
          statusRefreshIncomplete = true;
          return;
        }
        throw error;
      }
    }));
    return { items: items.filter(item => item !== undefined),
      ...(candidates.length > pageSize ? { nextCursor: workflowRunActivityCursor({ terminal: 0, ...page[pageSize - 1] }) } : {}),
      ...(statusRefreshIncomplete ? { statusRefreshIncomplete: true } : {}) };
  }
}
