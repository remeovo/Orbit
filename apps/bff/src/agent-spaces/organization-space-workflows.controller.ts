import { Body, Controller, Delete, Get, Inject, Param, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { respondOrganizationSpace } from "./organization-agent-spaces.controller.js";
import { OrganizationSpaceWorkflows } from "./organization-space-workflows.service.js";

/** 组织空间的固定 Workflow 版本目录与绑定。 */
@Controller("/api/organization-agent-spaces/:id")
export class OrganizationSpaceWorkflowsController {
  constructor(@Inject(OrganizationSpaceWorkflows) private readonly workflows: OrganizationSpaceWorkflows) {}

  @Get("workflows") list(@Param("id") id: string, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.workflows.list(id));
  }
  @Get("available-workflow-versions") available(@Param("id") id: string, @Query("cursor") cursor: unknown, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.workflows.available(id, cursor));
  }
  @Post("workflows") bind(@Param("id") id: string, @Body() body: Record<string, unknown>, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.workflows.bind(id, body ?? {}));
  }
  @Delete("workflows/:versionId") unbind(@Param("id") id: string, @Param("versionId") versionId: string, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.workflows.unbind(id, versionId));
  }
}
