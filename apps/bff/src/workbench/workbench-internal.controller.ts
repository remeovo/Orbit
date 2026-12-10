import { Body, Controller, Inject, Post, Req, Res } from "@nestjs/common";
import type { IncomingMessage, ServerResponse } from "node:http";
import { writeJson, errorPayload } from "../http/http-utils.js";
import { WorkbenchOperations } from "./workbench-operations.service.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 服务调用专用入口：拒绝浏览器来源，只接受活动回合的短期授权和部署服务身份。 */
@Controller("/api/workbench/internal")
export class WorkbenchInternalController {
  constructor(@Inject(WorkbenchOperations) private readonly operations: WorkbenchOperations) {}
  @Post("tools") async call(@Body() body: unknown, @Req() req: IncomingMessage, @Res() res: ServerResponse) {
    try {
      const tokens = req.headersDistinct["x-orbit-workbench-grant"];
      if (req.headers.origin || req.headers["sec-fetch-site"] || tokens?.length !== 1 || req.headersDistinct.authorization && req.headersDistinct.authorization.length !== 1) throw new WorkbenchError("WORKBENCH_FORBIDDEN", "该入口只接受受信执行器。", 403);
      const result = await this.operations.call(tokens[0], req.headers.authorization, body);
      writeJson(res, 200, { ok: true, data: result });
    } catch (error) { writeJson(res, error instanceof WorkbenchError ? error.status : 500, errorPayload(error instanceof WorkbenchError ? error.code : "WORKBENCH_FAILED", "产品工具调用被拒绝或失败。")); }
  }
}
