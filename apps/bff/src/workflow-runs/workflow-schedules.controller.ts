import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { respondWorkflowRun } from "./workflow-runs.controller.js";
import { WorkflowSchedulesService } from "./workflow-schedules.service.js";

/** Local schedule management for published Workflows. */
@Controller("/api/workflow-schedules")
export class WorkflowSchedulesController {
  constructor(@Inject(WorkflowSchedulesService) private readonly schedules: WorkflowSchedulesService) {}

  @Get() list(@Query("workflowId") id: unknown, @Res() res: ServerResponse) {
    return respondWorkflowRun(res, 200, () => this.schedules.list(id));
  }

  @Post() create(@Body() body: unknown, @Res() res: ServerResponse) {
    return respondWorkflowRun(res, 201, () => this.schedules.create(body));
  }

  @Patch(":id") update(@Param("id") id: string, @Body() body: { status?: unknown }, @Res() res: ServerResponse) {
    return respondWorkflowRun(res, 200, () => this.schedules.update(id, body?.status));
  }

  @Delete(":id") remove(@Param("id") id: string, @Res() res: ServerResponse) {
    return respondWorkflowRun(res, 200, () => this.schedules.remove(id));
  }

  @Post(":id/run") run(@Param("id") id: string, @Body() body: { requestId?: unknown }, @Res() res: ServerResponse) {
    return respondWorkflowRun(res, 202, () => this.schedules.runNow(id, body?.requestId));
  }
}
