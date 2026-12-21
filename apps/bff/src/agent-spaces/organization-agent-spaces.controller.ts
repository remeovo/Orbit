import { Body, Controller, Get, Inject, Param, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import { errorPayload, writeJson } from "../http/http-utils.js";
import { OrganizationAuthorizationError } from "../identity/organization-authorization.js";
import { AgentSpaceError } from "./agent-space-access.js";
import { OrganizationAgentSpacesService } from "./organization-agent-spaces.service.js";

/** Sends the common organization space API result or a known authorization/domain error. */
export function respondOrganizationSpace(res: Response, operation: () => unknown, status = 200) {
  try { writeJson(res, status, { ok: true, data: operation() }); }
  catch (error) {
    if (error instanceof AgentSpaceError) writeJson(res, error.status, errorPayload(error.code, error.message));
    else if (error instanceof OrganizationAuthorizationError) writeJson(res, 403, errorPayload(error.code, "当前组织角色无权执行此操作。"));
    else throw error;
  }
}

/** Organization space management endpoints admitted by the SaaS identity boundary. */
@Controller("/api/organization-agent-spaces")
export class OrganizationAgentSpacesController {
  constructor(@Inject(OrganizationAgentSpacesService) private readonly spaces: OrganizationAgentSpacesService) {}

  @Get() list(@Res() res: Response) { return respondOrganizationSpace(res, () => this.spaces.list()); }
  @Post() create(@Body() body: Record<string, unknown>, @Res() res: Response) { return respondOrganizationSpace(res, () => this.spaces.create(body ?? {}), 201); }
  @Get(":id") detail(@Param("id") id: string, @Res() res: Response) { return respondOrganizationSpace(res, () => this.spaces.detail(id)); }
  @Post(":id/members") member(@Param("id") id: string, @Body() body: Record<string, unknown>, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.spaces.member(id, body ?? {}));
  }
}
