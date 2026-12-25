import { Body, Controller, Get, Inject, Param, Post, Query, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import type { WorkbenchFile } from "@orbit/runtime-contracts";
import { errorPayload, writeJson } from "../http/http-utils.js";
import { WorkbenchError } from "./workbench.errors.js";
import { WorkbenchFiles } from "./workbench-files.service.js";

/** 仅可信图片可内联。其他原件统一下载，避免浏览器执行用户上传的文档。 */
export function sendWorkbenchFile(res: ServerResponse, file: WorkbenchFile, bytes: Buffer, preview = false) {
  const inline = preview && file.kind === "image";
  res.writeHead(200, {
    "Content-Type": inline ? file.mediaType : "application/octet-stream",
    "Content-Length": bytes.length,
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`)}`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  res.end(bytes);
}

/** 通用消息附件。原件下载与 Skill JSON 的暂存导入分离。 */
@Controller("/api/workbench/sessions/:id/files")
export class WorkbenchFilesController {
  constructor(@Inject(WorkbenchFiles) private readonly files: WorkbenchFiles) {}

  @Post() upload(@Param("id") id: string, @Query("name") name: unknown, @Body() body: unknown, @Res() res: ServerResponse) {
    return this.respond(res, async () => {
      if (typeof name !== "string" || !Buffer.isBuffer(body)) throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", "请提交附件原件。", 415);
      writeJson(res, 201, { ok: true, data: await this.files.upload(id, name, body) });
    });
  }
  @Get(":fileId") download(@Param("id") id: string, @Param("fileId") fileId: string, @Query("preview") preview: string | undefined, @Res() res: ServerResponse) {
    return this.respond(res, () => {
      const { file, bytes } = this.files.download(id, fileId);
      sendWorkbenchFile(res, file, bytes, preview === "1");
    });
  }
  @Get(":fileId/text") readText(@Param("id") id: string, @Param("fileId") fileId: string, @Query("part") part: string | undefined, @Res() res: ServerResponse) {
    return this.respond(res, () => {
      const index = part === undefined ? 1 : Number(part);
      if (!Number.isSafeInteger(index)) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "请输入有效段号。");
      writeJson(res, 200, { ok: true, data: this.files.readText(id, fileId, index) });
    });
  }
  private async respond(res: ServerResponse, action: () => Promise<void> | void) {
    res.setHeader("Cache-Control", "no-store");
    try { await action(); }
    catch (error) {
      writeJson(res, error instanceof WorkbenchError ? error.status : 500, errorPayload(error instanceof WorkbenchError ? error.code : "WORKBENCH_FAILED",
        error instanceof WorkbenchError ? error.message : "附件处理失败。"));
    }
  }
}
