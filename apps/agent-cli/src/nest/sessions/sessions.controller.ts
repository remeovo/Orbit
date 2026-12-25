import { parseWorkbenchSearchInput, type WorkbenchSearchInput } from "@orbit/runtime-contracts";
import { Body, Controller, Delete, Get, Inject, Param, Post, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import type { AgentService } from "../../service-api/index.js";
import { summarizeSession } from "../../service-api/sessions.js";
import { writeJson } from "../http.js";
import { AGENT_SESSIONS_SERVICE } from "../tokens.js";

@Controller("sessions")
export class SessionsController {
  constructor(
    @Inject(AGENT_SESSIONS_SERVICE)
    private readonly service: Pick<
      AgentService,
      "createSession" | "listSessionSummaries" | "searchSessionTitles" | "getSessionDetail" | "compactSession" | "deleteSession"
    >,
  ) {}

  @Get()
  list(): Record<string, unknown> {
    return {
      ok: true,
      sessions: this.service.listSessionSummaries(),
    };
  }

  @Post()
  async create(@Body() body: { agent?: unknown }, @Res() res: ServerResponse): Promise<void> {
    const session = await this.service.createSession(body.agent);
    writeJson(res, 201, { ok: true, session: summarizeSession(session) });
  }

  @Post("search")
  search(@Body() body: unknown, @Res() res: ServerResponse): void {
    let input: WorkbenchSearchInput;
    try {
      input = parseWorkbenchSearchInput(body);
      if (input.kind !== "session") throw new Error("仅支持搜索普通会话。");
    } catch (error) {
      writeJson(res, 400, { ok: false, error: { code: "SEARCH_INPUT_INVALID", message: (error as Error).message } });
      return;
    }
    writeJson(res, 200, { ok: true, ...this.service.searchSessionTitles(input) });
  }

  @Get(":sessionId")
  async detail(@Param("sessionId") sessionId: string, @Res() res: ServerResponse): Promise<void> {
    if (res.destroyed) return;
    const controller = new AbortController();
    const close = () => controller.abort();
    res.once("close", close);
    try {
      const session = await this.service.getSessionDetail(sessionId, controller.signal);
      if (res.destroyed) return;
      writeJson(res, session ? 200 : 404, session
        ? { ok: true, session }
        : {
            ok: false,
            error: { code: "SESSION_NOT_FOUND", message: `session not found: ${sessionId}` },
          });
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      res.off("close", close);
    }
  }

  @Delete(":sessionId")
  async remove(@Param("sessionId") sessionId: string, @Res() res: ServerResponse): Promise<void> {
    const result = await this.service.deleteSession(sessionId);
    if (result === "busy") {
      writeJson(res, 409, { ok: false, error: { code: "SESSION_BUSY", message: "对话正在运行，暂时无法删除。" } });
      return;
    }
    // A repeated request can still finish clearing the workspace association.
    writeJson(res, 200, { ok: true });
  }

  @Post(":sessionId/compact")
  async compact(
    @Param("sessionId") sessionId: string,
    @Body() body: { keepRecent?: number },
    @Res() res: ServerResponse,
  ): Promise<void> {
    try {
      const result = await this.service.compactSession(sessionId, body?.keepRecent);
      writeJson(res, 200, { ok: true, result });
    } catch (error) {
      const code = (error as { code?: string }).code ?? "SESSION_COMPACTION_FAILED";
      writeJson(res, code === "SESSION_BUSY" ? 409 : code === "SESSION_NOT_FOUND" ? 404 : 400, {
        ok: false,
        error: { code, message: error instanceof Error ? error.message : String(error) },
      });
    }
  }
}
