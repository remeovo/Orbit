import { Body, Controller, Get, Inject, Param, Patch, Post, Query, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { AgentSpaceError } from "../agent-spaces/agent-space-access.js";
import { errorPayload, writeJson } from "../http/http-utils.js";
import { OrganizationModelConnectionError } from "../models/organization-model-connection-input.js";
import { OrganizationAuthorizationError } from "../identity/organization-authorization.js";
import { PersonalWorkbench } from "./personal-workbench.service.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import { WorkbenchError } from "./workbench.errors.js";

/** SaaS 会话入口，认证中间件分别控制个人与组织路由。 */
@Controller(["/api/personal-workbench/sessions", "/api/organization-workbench/sessions"])
export class PersonalWorkbenchController {
  constructor(@Inject(WorkbenchStateService) private readonly state: WorkbenchStateService,
    @Inject(PersonalWorkbench) private readonly service: PersonalWorkbench) {}

  @Get() list(@Query() query: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.state.list(query)); }
  @Post() create(@Body() body: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.service.create(body), 201); }
  @Get(":id") get(@Param("id") id: string, @Res() res: ServerResponse) { return this.respond(res, () => this.state.get(id)); }
  @Get(":id/history") history(@Param("id") id: string, @Query() query: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.state.history(id, query)); }
  @Get(":id/events") events(@Param("id") id: string, @Query() query: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.state.events(id, query)); }
  @Patch(":id/workspace") move(@Param("id") id: string, @Body() body: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.state.move(id, body)); }
  @Post(":id/messages") send(@Param("id") id: string, @Body() body: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.service.start(id, body), 202); }
  @Post(":id/turns/:turnId/cancel") cancel(@Param("id") id: string, @Param("turnId") turn: string, @Res() res: ServerResponse) { return this.respond(res, () => this.service.cancel(id, turn)); }

  private respond(res: ServerResponse, action: () => unknown, status = 200) {
    try { writeJson(res, status, { ok: true, data: action() }); }
    catch (error) {
      if (error instanceof WorkbenchError || error instanceof AgentSpaceError || error instanceof OrganizationModelConnectionError) {
        writeJson(res, error instanceof OrganizationModelConnectionError ? error.statusCode : error.status, errorPayload(error.code, error.message));
      } else if (error instanceof OrganizationAuthorizationError) {
        writeJson(res, error.statusCode, errorPayload(error.code, "当前组织角色无权执行此操作。"));
      } else writeJson(res, 500, errorPayload("WORKBENCH_FAILED", "主会话操作失败。"));
    }
  }
}
