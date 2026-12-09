import { Body, Controller, Get, Inject, Param, Patch, Post, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { writeJson, errorPayload } from "../http/http-utils.js";
import { BuilderWorkflowService } from "./builder-workflow.service.js";
import { AgentBuilderError } from "./agent-builder.service.js";
import { builderSessionView } from "./builder-session-history.js";
import type { AgentBuilderSession } from "@orbit/runtime-contracts";
/** 本地搭建助手的显式角色验证与草稿生成入口，不自动执行最终 Workflow。 */
@Controller("/api/agent-builder/sessions/:id/workflow")
export class BuilderWorkflowController {
  constructor(@Inject(BuilderWorkflowService) private readonly service: BuilderWorkflowService) {}
  @Patch() update(@Param("id") id: string, @Body() body: { revision: number; design: unknown }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.update(id, body?.revision, body?.design)); }
  @Get("status") status(@Param("id") id: string, @Res() res: ServerResponse) { return this.respond(res, () => this.service.status(id)); }
  @Post("roles/:roleId/prepare") prepare(@Param("id") id: string, @Param("roleId") roleId: string, @Body() body: { revision: number }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.prepareRole(id, body?.revision, roleId)); }
  @Post("roles/:roleId/test") test(@Param("id") id: string, @Param("roleId") roleId: string, @Body() body: { revision: number }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.testRole(id, body?.revision, roleId)); }
  @Post("materialize") materialize(@Param("id") id: string, @Body() body: { revision: number }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.materialize(id, body?.revision)); }
  private async respond(res: ServerResponse, action: () => Promise<unknown>) {
    try { const data = await action(); writeJson(res, 200, { ok: true, data: data && typeof data === "object" && "messages" in data ? builderSessionView(data as AgentBuilderSession) : data }); }
    catch (error) { writeJson(res, error instanceof AgentBuilderError ? error.status : 400, errorPayload(error instanceof AgentBuilderError ? error.code : "BUILDER_INVALID", error instanceof AgentBuilderError ? error.message : "流程操作未完成，请检查模型、角色试跑和节点配置。")); }
  }
}
