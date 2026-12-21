import { Body, Controller, Get, Inject, Param, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import { AgentSpaceAccess } from "./agent-space-access.js";
import { AgentSpaceFiles } from "./agent-space-files.js";
import { respondOrganizationSpace } from "./organization-agent-spaces.controller.js";

/** Workflow 与 CSV Agent 共用组织空间文件入口。 */
@Controller("/api/organization-agent-spaces/:id")
export class OrganizationAgentSpaceFilesController {
  constructor(@Inject(AgentSpaceAccess) private readonly access: AgentSpaceAccess,
    @Inject(AgentSpaceFiles) private readonly files: AgentSpaceFiles) {}

  @Get("files") list(@Param("id") id: string, @Res() res: Response) {
    return respondOrganizationSpace(res, () => this.files.list(this.access.require(id, "read", true)));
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
}
