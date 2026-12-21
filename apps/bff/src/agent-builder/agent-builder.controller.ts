import { builderSessionView } from "./builder-session-history.js";
import type { AgentBuilderSession } from "@orbit/runtime-contracts";
import { Body, Controller, HttpCode, Get, Inject, Param, Patch, Post, Query, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { createBuilderEventEmitter, type AgentBuilderEvent } from "@orbit/runtime-contracts";
import { writeJson, errorPayload } from "../http/http-utils.js";
import { AgentBuilderError, AgentBuilderService } from "./agent-builder.service.js";

/** 搭建会话与用户草稿之间的薄 HTTP 边界。 */
@Controller("/api/agent-builder")
export class AgentBuilderController {
  constructor(@Inject(AgentBuilderService) private readonly service: AgentBuilderService) {}
  @Get("profile") profile(@Res() res: ServerResponse) { return this.respond(res, () => this.service.profile()); }
  @Post("sessions/:id/profile") adoptProfile(@Param("id") id: string, @Body() body: { revision: number; fingerprint: string }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.adoptProfile(id, body.revision, body.fingerprint)); }
  @Get("catalog") catalog(@Res() res: ServerResponse) { return this.respond(res, () => this.service.catalog()); }
  @Get("session-pages") page(@Query() query: { lifecycle?: string; cursor?: string; search?: string; limit?: string; agentId?: string; mode?: string }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.page(query)); }
  @Get("sessions/:id/history") history(@Param("id") id: string, @Query() query: { beforeId?: string; limit?: string }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.history(id, query)); }
  @Patch("sessions/:id/lifecycle") lifecycle(@Param("id") id: string, @Body() body: { revision: number; lifecycle: "active" | "archived" | "deleted" }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.lifecycle(id, body?.revision, body?.lifecycle)); }
  @Get("sessions") list(@Res() res: ServerResponse) { return this.respond(res, () => this.service.list()); }
  @Post("sessions") create(@Body() body: { modelId: string; agentId?: string; mode?: "agent" | "workflow" }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.create(body)); }
  @Get("sessions/:id") get(@Param("id") id: string, @Res() res: ServerResponse) { return this.respond(res, () => this.service.view(id)); }
  @Get("sessions/:id/turns/:turnId") getTurn(@Param("id") id: string, @Param("turnId") turnId: string, @Res() res: ServerResponse) { return this.respond(res, () => this.service.getTurn(id, turnId)); }
  @Post("sessions/:id/turns/:turnId/cancel") cancelTurn(@Param("id") id: string, @Param("turnId") turnId: string, @Res() res: ServerResponse) { return this.respond(res, () => this.service.cancelTurn(id, turnId)); }
  @Patch("sessions/:id/plan") plan(@Param("id") id: string, @Body() body: { revision: number; plan: unknown }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.updatePlan(id, body.revision, body.plan)); }
  @Post("sessions/:id/plan/undo") undo(@Param("id") id: string, @Body() body: { revision: number; changeId: string }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.undoPlan(id, body?.revision, body?.changeId)); }
  @Post("sessions/:id/apply") apply(@Param("id") id: string, @Body() body: { revision: number }, @Res() res: ServerResponse) { return this.respond(res, () => this.service.apply(id, body.revision)); }
  @Post("sessions/:id/messages")
  @HttpCode(200)
  async turn(@Param("id") id: string, @Body() body: { revision: number; modelId: string; message: string; turnId: string }, @Res() res: ServerResponse) {
    const controller = new AbortController();
    const close = () => controller.abort();
    res.once("close", close);
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.flushHeaders();
    const write = (event: AgentBuilderEvent) => { if (!res.destroyed) res.write(`${JSON.stringify(event)}\n`); };
    const emit = typeof body?.turnId === "string" && /^[\w-]{1,80}$/.test(body.turnId) ? createBuilderEventEmitter(body.turnId, write) : write;
    try { await this.service.turn(id, body, emit, controller.signal); }
    catch (error) {
      if (!controller.signal.aborted) emit({ type: "error", code: error instanceof AgentBuilderError ? error.code : "BUILDER_FAILED", message: error instanceof AgentBuilderError ? error.message : "搭建操作失败，请重新加载会话后重试。" });
    } finally { res.off("close", close); res.end(); }
  }
  private async respond(res: ServerResponse, action: () => Promise<unknown>) {
    try { const data = await action(); writeJson(res, 200, { ok: true, data: data && typeof data === "object" && "messages" in data && "plan" in data && !("historyWindow" in data) ? builderSessionView(data as AgentBuilderSession) : data }); }
    catch (error) {
      if (error instanceof AgentBuilderError) writeJson(res, error.status, errorPayload(error.code, error.message));
      else writeJson(res, 500, errorPayload("BUILDER_FAILED", "搭建操作失败，当前方案仍保留。"));
    }
  }
}
