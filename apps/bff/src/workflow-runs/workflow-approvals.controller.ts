import { Controller, Get, Inject, Query, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { WorkflowApprovalsService } from "./workflow-approvals.service.js";
import { respondWorkflowRun } from "./workflow-runs.controller.js";

/** 当前组织审批人的待办查询。审批写入仍由具体运行的恢复接口处理。 */
@Controller("/api/workflow-approvals")
export class WorkflowApprovalsController {
  constructor(@Inject(WorkflowApprovalsService) private readonly approvals: WorkflowApprovalsService) {}

  @Get()
  list(@Query("cursor") cursor: unknown, @Res() res: ServerResponse): Promise<void> {
    return respondWorkflowRun(res, 200, () => this.approvals.list(cursor));
  }
}
