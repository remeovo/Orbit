import { WorkbenchFiles } from "./workbench-files.service.js";
import { sendWorkbenchFile } from "./workbench-files.controller.js";
import { WorkbenchGrants } from "./workbench-grants.service.js";
import { Body, Controller, Get, Inject, Param, Post, Req, Res } from "@nestjs/common";
import type { IncomingMessage, ServerResponse } from "node:http";
import { writeJson, errorPayload } from "../http/http-utils.js";
import { WorkbenchOperations } from "./workbench-operations.service.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 服务调用专用入口：拒绝浏览器来源，只接受活动回合的短期授权和部署服务身份。 */
@Controller("/api/workbench/internal")
export class WorkbenchInternalController {
  constructor(@Inject(WorkbenchOperations) private readonly operations: WorkbenchOperations,
    @Inject(WorkbenchGrants) private readonly grants: WorkbenchGrants, @Inject(WorkbenchFiles) private readonly files: WorkbenchFiles) {}
  @Get("images/:fileId") image(@Param("fileId") fileId: string, @Req() req: IncomingMessage, @Res() res: ServerResponse) {
    try {
      const scope = this.grants.require(this.grant(req), req.headers.authorization);
      const { file, bytes } = this.files.image(scope.sessionId, scope.turnId, fileId);
      sendWorkbenchFile(res, file, bytes, true);
    } catch (error) { writeJson(res, error instanceof WorkbenchError ? error.status : 500, errorPayload("WORKBENCH_ATTACHMENT_INVALID", "无法读取本轮图片。")); }
  }
  private grant(req: IncomingMessage) {
    const tokens = req.headersDistinct["x-orbit-workbench-grant"];
    if (req.headers.origin || req.headers["sec-fetch-site"] || tokens?.length !== 1 || req.headersDistinct.authorization && req.headersDistinct.authorization.length !== 1) throw new WorkbenchError("WORKBENCH_FORBIDDEN", "该入口只接受受信执行器。", 403);
    return tokens[0];
  }
  @Post("tools") async call(@Body() body: unknown, @Req() req: IncomingMessage, @Res() res: ServerResponse) {
    try {
      const result = await this.operations.call(this.grant(req), req.headers.authorization, body);
      writeJson(res, 200, { ok: true, data: result });
    } catch (error) { writeJson(res, error instanceof WorkbenchError ? error.status : 500, errorPayload(error instanceof WorkbenchError ? error.code : "WORKBENCH_FAILED", "产品工具调用被拒绝或失败。")); }
  }
}
