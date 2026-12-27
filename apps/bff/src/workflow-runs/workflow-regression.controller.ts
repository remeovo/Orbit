import { Body, Controller, Get, Inject, Param, Post, Put, Res } from "@nestjs/common";
import { WorkflowResourceLimitError, type WorkflowRegressionEvent } from "@orbit/workflow-core";
import type { ServerResponse } from "node:http";
import { errorPayload, writeJson } from "../http/http-utils.js";
import { writeStreamChunk } from "../stream-utils.js";
import { WorkflowDomainError } from "../workflows/workflows.errors.js";
import { WorkflowRegressionService } from "./workflow-regression.service.js";
import { WorkflowRunControlError } from "./workflow-runs.errors.js";

function errorDetails(error: unknown) {
  if (error instanceof WorkflowRunControlError || error instanceof WorkflowDomainError || error instanceof WorkflowResourceLimitError) {
    return { status: error.statusCode, code: error.code, message: error.message };
  }
  return { status: 500, code: "WORKFLOW_REGRESSION_ERROR", message: "发布前回归未完成，请检查服务后重试。" };
}

function respond(res: ServerResponse, action: () => unknown) {
  try { writeJson(res, 200, { ok: true, data: action() }); }
  catch (error) {
    const { status, code, message } = errorDetails(error);
    writeJson(res, status, errorPayload(code, message));
  }
}

/** 本地发布回归 API，执行请求断开时停止后续用例并取消当前活动运行。 */
@Controller("/api/workflows/:id/regression")
export class WorkflowRegressionController {
  constructor(@Inject(WorkflowRegressionService) private readonly service: WorkflowRegressionService) {}

  @Get()
  get(@Param("id") id: string, @Res() res: ServerResponse) { respond(res, () => this.service.get(id)); }

  @Put()
  save(@Param("id") id: string, @Body() body: { text?: unknown; baselineVersionId?: unknown; expectedRevision?: unknown }, @Res() res: ServerResponse) {
    respond(res, () => this.service.save(id, body));
  }

  @Post("stop")
  stop(@Param("id") id: string, @Body() body: { attemptId?: unknown }, @Res() res: ServerResponse) {
    respond(res, () => this.service.stop(id, body?.attemptId));
  }

  @Post("run")
  async run(@Param("id") id: string, @Body() body: { expectedRevision?: unknown; suiteId?: unknown }, @Res() res: ServerResponse) {
    const controller = new AbortController();
    const close = () => controller.abort();
    res.once("close", close);
    const emit = (event: WorkflowRegressionEvent) => {
      if (!res.headersSent) {
        res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" });
      }
      return writeStreamChunk(res, `${JSON.stringify(event)}\n`);
    };
    try { await this.service.run(id, body, controller.signal, emit); }
    catch (error) {
      if (!res.destroyed) {
        const { status, code, message } = errorDetails(error);
        if (res.headersSent) await emit({ type: "error", status, code, message });
        else writeJson(res, status, errorPayload(code, message));
      }
    } finally {
      res.off("close", close);
      if (!res.writableEnded) res.end();
    }
  }
}
