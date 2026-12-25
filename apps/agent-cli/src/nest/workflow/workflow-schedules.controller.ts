import { Body, Controller, Delete, Get, Inject, NotFoundException, Param, Patch, Post, BadRequestException, UseGuards, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import type { IncomingMessage } from "node:http";
import { parseWorkflowSchedule } from "@orbit/runtime-contracts";
import { WorkflowSchedulesRuntime } from "../../mastra/workflows/workflow-schedules.js";

@Injectable()
class WorkflowScheduleServiceRequest implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<IncomingMessage>();
    return !req.headers.origin && !req.headers["sec-fetch-site"];
  }
}

/** Local service-authenticated API for native workflow schedules. */
@Controller("workflow-schedules")
@UseGuards(WorkflowScheduleServiceRequest)
export class WorkflowSchedulesController {
  constructor(@Inject(WorkflowSchedulesRuntime) private readonly schedules: WorkflowSchedulesRuntime) {}

  @Get() async list() { return { data: await this.schedules.list() }; }

  @Post() async create(@Body() body: unknown) {
    try { return { data: await this.schedules.create(parseWorkflowSchedule(body)) }; }
    catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "创建定时计划失败。"); }
  }

  @Patch(":id") async status(@Param("id") id: string, @Body() body: { status?: unknown }) {
    if (body?.status !== "active" && body?.status !== "paused") throw new BadRequestException("计划状态无效。");
    await this.require(id);
    return { data: await this.schedules.setStatus(id, body.status) };
  }

  @Delete(":id") async remove(@Param("id") id: string) {
    await this.require(id);
    await this.schedules.remove(id);
    return { ok: true };
  }

  private async require(id: string) {
    if (!await this.schedules.require(id)) throw new NotFoundException("定时计划不存在。");
  }

}
