import { Body, Controller, Delete, Get, Inject, Module, Param, Patch, Post, Res, type DynamicModule } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { errorPayload, writeJson, writeProxyResult } from "../http/http-utils.js";
import { AgentSpaceError } from "./agent-space-access.js";
import { LocalSpaceConversations } from "./local-space-conversations.service.js";

@Controller("/api/local-agent-spaces")
class LocalSpaceConversationsController {
  constructor(@Inject(LocalSpaceConversations) private readonly directory: LocalSpaceConversations) {}

  @Get() list(@Res() res: ServerResponse) {
    return respond(res, () => writeJson(res, 200, { ok: true, data: this.directory.list() }));
  }

  @Post() create(@Body() body: Record<string, unknown>, @Res() res: ServerResponse) {
    return respond(res, () => writeJson(res, 201, { ok: true, data: this.directory.createSpace(body) }));
  }

  @Post(":id/conversations") newConversation(@Param("id") id: string, @Res() res: ServerResponse) {
    return respond(res, async () => writeProxyResult(res, await this.directory.createConversation(id)));
  }

  @Patch("conversations/:id") move(@Param("id") id: string, @Body() body: { workspaceId?: unknown }, @Res() res: ServerResponse) {
    return respond(res, async () => writeJson(res, 200, { ok: true, data: await this.directory.moveConversation(id, body?.workspaceId) }));
  }

  @Delete("conversations/:id") remove(@Param("id") id: string, @Res() res: ServerResponse) {
    return respond(res, async () => writeProxyResult(res, await this.directory.deleteConversation(id)));
  }
}

async function respond(res: ServerResponse, operation: () => unknown) {
  res.setHeader("Cache-Control", "no-store");
  try { await operation(); }
  catch (error) {
    if (error instanceof AgentSpaceError) writeJson(res, error.status, errorPayload(error.code, error.message));
    else writeJson(res, 500, errorPayload("SPACE_OPERATION_FAILED", "工作区操作失败。"));
  }
}

/** The local directory shares the product database and existing Orbit session bridge. */
@Module({})
export class LocalSpaceConversationsModule {
  static register(database: DynamicModule, runtime: DynamicModule): DynamicModule {
    return { module: LocalSpaceConversationsModule, imports: [database, runtime],
      controllers: [LocalSpaceConversationsController], providers: [LocalSpaceConversations] };
  }
}
