import { Body, Controller, Delete, Get, Inject, Param, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import { AgentSpaceRuns } from "./agent-space-runs.js";
import { AgentSpacesService } from "./agent-spaces.service.js";
import { respondOrganizationSpace } from "./organization-agent-spaces.controller.js";

/** 组织 CSV Agent 的版本管理和删除审批。 */
@Controller("/api/organization-agent-spaces/:id")
export class OrganizationAgentSpaceExecutionController {
  constructor(@Inject(AgentSpacesService) private readonly spaces: AgentSpacesService,
    @Inject(AgentSpaceRuns) private readonly runs: AgentSpaceRuns) {}

  @Get("workbench") detail(@Param("id") id: string, @Res() res: Response) { return respondOrganizationSpace(res, () => this.spaces.detail(id, true)); }
  @Get("available-versions") available(@Param("id") id: string, @Res() res: Response) { return respondOrganizationSpace(res, () => this.spaces.availableVersions(id, true)); }
  @Post("agents") bind(@Param("id") id: string, @Body() body: Record<string, unknown>, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.spaces.bind(id, body ?? {}, true));
  }
  @Delete("agents/:versionId") unbind(@Param("id") id: string, @Param("versionId") versionId: string, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.spaces.unbind(id, versionId, true));
  }
  @Post("runs/:runId/decision") decide(@Param("id") id: string, @Param("runId") runId: string, @Body() body: Record<string, unknown>, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.runs.decide(id, runId, body?.approved, true));
  }
}
