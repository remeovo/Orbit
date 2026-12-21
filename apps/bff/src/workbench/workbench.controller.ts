import { Body, Controller, Get, Inject, Param, Patch, Post, Query, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { errorPayload, writeJson } from "../http/http-utils.js";
import type { WorkbenchMessageInput } from "@orbit/runtime-contracts";
import { WorkbenchTaskTools } from "./workbench-task-tools.service.js";
import { WorkbenchExecution } from "./workbench-execution.service.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import { WorkbenchService } from "./workbench.service.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 主会话与异步执行的薄 HTTP 入口；任务状态、产品写入和模型执行各归其服务。 */
@Controller("/api/workbench")
export class WorkbenchController {
  constructor(@Inject(WorkbenchStateService) private readonly state: WorkbenchStateService, @Inject(WorkbenchService) private readonly service: WorkbenchService, @Inject(WorkbenchExecution) private readonly execution: WorkbenchExecution, @Inject(WorkbenchTaskTools) private readonly tasks: WorkbenchTaskTools) {}
  @Get("capabilities") capabilities(@Res() res: ServerResponse) { return this.respond(res, () => ({ sessions: true, execution: true })); }
  @Post("sessions") create(@Body() body: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.service.create(body)); }
  @Get("sessions") list(@Query() query: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.state.list(query)); }
  @Get("sessions/:id") get(@Param("id") id: string, @Res() res: ServerResponse) { return this.respond(res, () => this.state.get(id)); }
  @Get("sessions/:id/turns/:turnId") getTurn(@Param("id") id: string, @Param("turnId") turnId: string, @Res() res: ServerResponse) { return this.respond(res, () => this.state.getTurn(id, turnId)); }
  @Get("sessions/:id/tasks/:taskId/design") design(@Param("id") id: string, @Param("taskId") taskId: string, @Res() res: ServerResponse) { return this.respond(res, () => this.tasks.design(id, taskId)); }
  @Get("sessions/:id/history") history(@Param("id") id: string, @Query() query: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.state.history(id, query)); }
  @Get("sessions/:id/events") events(@Param("id") id: string, @Query() query: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.state.events(id, query)); }
  @Patch("sessions/:id/lifecycle") lifecycle(@Param("id") id: string, @Body() body: unknown, @Res() res: ServerResponse) {
    return this.respond(res, () => this.state.lifecycle(id, body));
  }
  @Patch("sessions/:id/workspace") workspace(@Param("id") id: string, @Body() body: unknown, @Res() res: ServerResponse) {
    return this.respond(res, () => this.state.move(id, body));
  }
  @Post("sessions/:id/messages") messages(@Param("id") id: string, @Body() body: WorkbenchMessageInput, @Res() res: ServerResponse) { return this.respond(res, () => this.execution.start(id, body), 202); }
  @Post("sessions/:id/turns/:turnId/cancel") cancel(@Param("id") id: string, @Param("turnId") turnId: string, @Res() res: ServerResponse) { return this.respond(res, () => this.execution.cancel(id, turnId)); }
  private async respond(res: ServerResponse, action: () => unknown, status = 200) {
    res.setHeader("Cache-Control", "no-store");
    try { writeJson(res, status, { ok: true, data: await action() }); }
    catch (error) { writeJson(res, error instanceof WorkbenchError ? error.status : 500, errorPayload(error instanceof WorkbenchError ? error.code : "WORKBENCH_FAILED", error instanceof WorkbenchError ? error.message : "主会话操作失败，已保存记录仍保留。")); }
  }
}
