import { Body, Controller, Delete, Get, Inject, Param, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import { errorPayload, writeJson } from "../http/http-utils.js";
import { AgentSpaceAccess, AgentSpaceError } from "./agent-space-access.js";
import { AgentSpaceFiles } from "./agent-space-files.js";
import { AgentSpacesService } from "./agent-spaces.service.js";
import { AgentSpaceRuns } from "./agent-space-runs.js";

async function respond(res: Response, action: () => unknown) {
  try {
    const data = await action();
    if (!res.headersSent && !res.writableEnded && !res.destroyed) writeJson(res, 200, { ok: true, data });
  } catch (error) {
    if (res.headersSent || res.writableEnded || res.destroyed) return;
    if (error instanceof AgentSpaceError) writeJson(res, error.status, errorPayload(error.code, error.message));
    else writeJson(res, 500, errorPayload("SPACE_OPERATION_FAILED", "空间操作失败。"));
  }
}

@Controller("/api/agent-spaces")
export class AgentSpacesController {
  constructor(@Inject(AgentSpacesService) private readonly spaces: AgentSpacesService,
    @Inject(AgentSpaceAccess) private readonly access: AgentSpaceAccess,
    @Inject(AgentSpaceFiles) private readonly files: AgentSpaceFiles,
    @Inject(AgentSpaceRuns) private readonly runs: AgentSpaceRuns) {}

  @Get() list(@Res() res: Response) { return respond(res, () => this.spaces.list()); }
  @Post() create(@Body() body: Record<string, unknown>, @Res() res: Response) { return respond(res, () => this.spaces.create(body ?? {})); }
  @Get(":id") detail(@Param("id") id: string, @Res() res: Response) { return respond(res, () => this.spaces.detail(id)); }
  @Post(":id/members") member(@Param("id") id: string, @Body() body: Record<string, unknown>, @Res() res: Response) {
    return respond(res, () => this.spaces.member(id, body ?? {}));
  }
  @Get(":id/available-versions") available(@Param("id") id: string, @Res() res: Response) {
    return respond(res, () => this.spaces.availableVersions(id));
  }
  @Post(":id/agents") bind(@Param("id") id: string, @Body() body: Record<string, unknown>, @Res() res: Response) {
    return respond(res, () => this.spaces.bind(id, body ?? {}));
  }
  @Delete(":id/agents/:versionId") unbind(@Param("id") id: string, @Param("versionId") versionId: string, @Res() res: Response) {
    return respond(res, () => this.spaces.unbind(id, versionId));
  }
  @Post(":id/files") upload(@Param("id") id: string, @Body() body: Record<string, unknown>, @Res() res: Response) {
    return respond(res, () => this.files.upload(id, body ?? {}));
  }
  @Get(":id/files/:fileId") download(@Param("id") id: string, @Param("fileId") fileId: string, @Res() res: Response) {
    let file: ReturnType<AgentSpaceFiles["read"]>;
    try { file = this.files.read(this.access.require(id, "read"), fileId); }
    catch (error) { return respond(res, () => { throw error; }); }
    res.attachment(file.name).type("application/octet-stream").setHeader("X-Content-Type-Options", "nosniff");
    res.send(file.csv);
  }
  @Post(":id/files/:fileId/restore") restore(@Param("id") id: string, @Param("fileId") fileId: string, @Res() res: Response) {
    return respond(res, () => this.files.setTrashed(this.access.require(id, "manage"), fileId, false));
  }
  @Post(":id/runs") start(@Param("id") id: string, @Body() body: Record<string, unknown>, @Res() res: Response) {
    return respond(res, () => this.runs.startPersonal(id, body ?? {}));
  }
  @Post(":id/runs/:runId/decision") decide(@Param("id") id: string, @Param("runId") runId: string,
    @Body() body: Record<string, unknown>, @Res() res: Response) {
    return respond(res, () => this.runs.decide(id, runId, body?.approved));
  }
}
