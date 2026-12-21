import { Body, Controller, Delete, Get, Inject, Param, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import { AgentSpaceAccess } from "./agent-space-access.js";
import { AgentSpaceFiles } from "./agent-space-files.js";
import { AgentSpaceRuns } from "./agent-space-runs.js";
import { AgentSpacesService } from "./agent-spaces.service.js";
import { respondOrganizationSpace } from "./organization-agent-spaces.controller.js";

/** Organization CSV resources are scoped individually before serving files or changing bindings. */
@Controller("/api/organization-agent-spaces/:id")
export class OrganizationAgentSpaceExecutionController {
  constructor(@Inject(AgentSpaceAccess) private readonly access: AgentSpaceAccess,
    @Inject(AgentSpacesService) private readonly spaces: AgentSpacesService,
    @Inject(AgentSpaceFiles) private readonly files: AgentSpaceFiles,
    @Inject(AgentSpaceRuns) private readonly runs: AgentSpaceRuns) {}

  @Get("workbench") detail(@Param("id") id: string, @Res() res: Response) { return respondOrganizationSpace(res, () => this.spaces.detail(id, true)); }
  @Get("available-versions") available(@Param("id") id: string, @Res() res: Response) { return respondOrganizationSpace(res, () => this.spaces.availableVersions(id, true)); }
  @Post("agents") bind(@Param("id") id: string, @Body() body: Record<string, unknown>, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.spaces.bind(id, body ?? {}, true));
  }
  @Delete("agents/:versionId") unbind(@Param("id") id: string, @Param("versionId") versionId: string, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.spaces.unbind(id, versionId, true));
  }
  @Post("files") upload(@Param("id") id: string, @Body() body: Record<string, unknown>, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.files.upload(id, body ?? {}, true));
  }
  @Get("files/:fileId") download(@Param("id") id: string, @Param("fileId") fileId: string, @Res() res: Response) {
    let file: ReturnType<AgentSpaceFiles["read"]>;
    try { file = this.files.read(this.access.require(id, "read", true), fileId); }
    catch (error) { return respondOrganizationSpace(res, () => { throw error; }); }
    res.attachment(file.name).type("application/octet-stream").setHeader("X-Content-Type-Options", "nosniff");
    res.send(file.csv);
  }
  @Post("files/:fileId/restore") restore(@Param("id") id: string, @Param("fileId") fileId: string, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.files.setTrashed(this.access.require(id, "manage", true), fileId, false));
  }
  @Post("runs/:runId/decision") decide(@Param("id") id: string, @Param("runId") runId: string, @Body() body: Record<string, unknown>, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.runs.decide(id, runId, body?.approved, true));
  }
}
