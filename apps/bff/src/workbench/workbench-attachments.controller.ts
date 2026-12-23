import { Body, Controller, Delete, Get, Inject, Param, Post, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { writeJson, errorPayload } from "../http/http-utils.js";
import { WorkbenchAttachments } from "./workbench-attachments.service.js";
import { WorkbenchError } from "./workbench.errors.js";
/** 会话 JSON 的暂存与只读预览。导入经产品工具执行。 */
@Controller("/api/workbench/sessions/:id/attachments")
export class WorkbenchAttachmentsController {
  constructor(@Inject(WorkbenchAttachments) private readonly attachments: WorkbenchAttachments) {}
  @Get() list(@Param("id") id: string, @Res() res: ServerResponse) { return this.respond(res, () => this.attachments.list(id)); }
  @Post() upload(@Param("id") id: string, @Body() value: unknown, @Res() res: ServerResponse) { return this.respond(res, () => this.attachments.upload(id, value)); }
  @Get(":attachmentId/workflow-preview") preview(@Param("id") id: string, @Param("attachmentId") attachmentId: string, @Res() res: ServerResponse) { return this.respond(res, () => this.attachments.previewWorkflow(id, attachmentId)); }
  @Delete(":attachmentId") remove(@Param("id") id: string, @Param("attachmentId") attachmentId: string, @Res() res: ServerResponse) { return this.respond(res, () => this.attachments.remove(id, attachmentId)); }
  private async respond(res: ServerResponse, action: () => Promise<unknown>) {
    res.setHeader("Cache-Control", "no-store");
    try { writeJson(res, 200, { ok: true, data: await action() }); }
    catch (error) { writeJson(res, error instanceof WorkbenchError ? error.status : 400, errorPayload(error instanceof WorkbenchError ? error.code : "WORKBENCH_ATTACHMENT_INVALID", error instanceof WorkbenchError ? error.message : "附件校验失败。")); }
  }
}
