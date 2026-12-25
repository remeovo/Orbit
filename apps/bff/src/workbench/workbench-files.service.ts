import { Inject, Injectable } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { WORKBENCH_FILE_LIMITS as limits, type WorkbenchFile, type WorkbenchRunInputFile } from "@orbit/runtime-contracts";
import { assertWorkflowInputBudget, WorkflowResourceLimitError, WORKFLOW_PAYLOAD_LIMITS } from "@orbit/workflow-core";
import { extractText, getDocumentProxy } from "unpdf";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { WorkbenchRepository } from "./workbench.repository.js";
import { WorkbenchError } from "./workbench.errors.js";

const textExtensions = new Set([".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".jsonl", ".log", ".xml", ".yaml", ".yml", ".html", ".css", ".js", ".ts", ".tsx", ".py", ".sql"]);
const imageTypes = {
  png: "image/png", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
};
function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return imageTypes.png;
  if (bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return imageTypes.jpeg;
  if (["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))) return imageTypes.gif;
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return imageTypes.webp;
}

async function readableText(bytes: Buffer, extension: string) {
  if (extension === ".pdf" && bytes.toString("ascii", 0, 5) === "%PDF-") {
    const doc = await getDocumentProxy(Uint8Array.from(bytes), { stopAtErrors: true, disableFontFace: true });
    try {
      if (doc.numPages > 200) throw new WorkbenchError("WORKBENCH_ATTACHMENT_LIMIT", "可提取正文的 PDF 最多 200 页。", 413);
      const result = await extractText(doc, { mergePages: false });
      return result.text.map((text, index) => text.trim() ? `第 ${index + 1} 页\n${text}` : "").filter(Boolean).join("\n\n");
    } finally { await doc.loadingTask.destroy(); }
  }
  if (!textExtensions.has(extension) || bytes.includes(0)) return undefined;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return undefined; }
}

/** 管理主会话文件原件、暂存及按段读取。文件名永远不参与路径生成。 */
@Injectable()
export class WorkbenchFiles {
  private readonly root: string;
  constructor(@Inject(WorkflowDatabase) storage: WorkflowDatabase, @Inject(WorkbenchRepository) private readonly repository: WorkbenchRepository) {
    this.root = join(dirname(storage.databasePath), "workbench-files");
  }

  async upload(sessionId: string, name: string, bytes: Buffer): Promise<WorkbenchFile> {
    if (!name || name.length > 200 || /[\p{Cc}/\\]/u.test(name)) throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", "附件文件名无效。");
    if (bytes.length > limits.maxBytes) throw new WorkbenchError("WORKBENCH_ATTACHMENT_LIMIT", "单个文件最多 8 MiB。", 413);
    if (!bytes.length) throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", "请选择非空文件。");
    if (this.repository.session(sessionId).lifecycle !== "active") throw new WorkbenchError("WORKBENCH_READ_ONLY", "请先恢复会话。", 409);
    const extension = extname(name).toLowerCase();
    const image = imageType(bytes);
    let text: string | undefined;
    try { text = image ? undefined : await readableText(bytes, extension); }
    catch (error) {
      if (error instanceof WorkbenchError) throw error;
      throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", "无法读取 PDF。请确认文件完整且未加密。");
    }
    if (text && text.length > limits.maxBytes) throw new WorkbenchError("WORKBENCH_ATTACHMENT_LIMIT", "提取出的正文超过附件容量。", 413);
    const digest = createHash("sha256").update(bytes).digest("hex");
    return this.repository.transaction(() => {
      if (this.repository.session(sessionId).lifecycle !== "active") throw new WorkbenchError("WORKBENCH_READ_ONLY", "请先恢复会话。", 409);
      for (const expired of this.repository.removeExpiredFiles(Date.now() - limits.stagedTtlMs)) this.removeBlobs(expired.id);
      const existing = this.repository.stagedFile(sessionId, digest, name);
      if (existing) return existing;
      if (this.repository.stagedFileCount(sessionId) >= limits.maxPerMessage * 3) throw new WorkbenchError("WORKBENCH_ATTACHMENT_LIMIT", "该会话待发送文件过多，请先发送或移除。", 429);
      const textChunks = text?.length ? Math.ceil(text.length / limits.chunkChars) : undefined;
      const file: WorkbenchFile = {
        id: randomUUID(), name, bytes: bytes.length,
        kind: image ? "image" : textChunks && extension !== ".pdf" ? "text" : "file",
        mediaType: image ?? (extension === ".pdf" ? "application/pdf" : textChunks ? "text/plain" : "application/octet-stream"),
        ...(textChunks ? { textChunks } : {}),
      };
      mkdirSync(this.root, { mode: 0o700, recursive: true });
      try {
        writeFileSync(this.blob(file.id), bytes, { flag: "wx", mode: 0o600 });
        if (textChunks) writeFileSync(this.blob(file.id, true), text!, { flag: "wx", mode: 0o600 });
        this.repository.stageFile(sessionId, digest, file);
      } catch (error) { this.removeBlobs(file.id); throw error; }
      return file;
    });
  }

  download(sessionId: string, fileId: string) {
    const { file } = this.boundFile(sessionId, fileId);
    return { file, bytes: this.readBlob(file.id) };
  }

  /** 当前轮自动读取图片，后续回合的图片用原消息查看。 */
  image(sessionId: string, turnId: string, fileId: string) {
    const entry = this.boundFile(sessionId, fileId);
    if (entry.turnId !== turnId || entry.file.kind !== "image") throw new WorkbenchError("WORKBENCH_FORBIDDEN", "图片不属于当前回合。", 403);
    return this.download(sessionId, fileId);
  }

  readText(sessionId: string, fileId: string, part: number) {
    const { file } = this.boundFile(sessionId, fileId);
    if (!file.textChunks) return { file, readable: false, message: "此附件没有可读取的文本正文。" };
    if (part < 1 || part > file.textChunks) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", `请选择第 1–${file.textChunks} 段。`);
    const text = this.readBlob(file.id, true).toString("utf8");
    const boundary = (index: number) => {
      const code = text.charCodeAt(index);
      return code >= 0xdc00 && code <= 0xdfff ? index - 1 : index;
    };
    return { file, part, text: text.slice(boundary((part - 1) * limits.chunkChars), boundary(part * limits.chunkChars)), ...(part < file.textChunks ? { nextPart: part + 1 } : {}) };
  }

  /** 直接映射已发送附件的完整提取文本，沿用运行输入容量限制。 */
  runInputs(sessionId: string, references: WorkbenchRunInputFile[], inputs?: Record<string, unknown>) {
    const textInputs = references.map(({ fileId, inputKey }) => {
      const { file } = this.boundFile(sessionId, fileId);
      if (!file.textChunks) throw new WorkbenchError("WORKBENCH_WORKFLOW_INPUT_INVALID", "该附件没有可用于试跑的文本正文。");
      // 提取文本每个非末段至少占用 chunkChars 个 UTF-8 字节，过长时不用读完整文件。
      if ((file.textChunks - 1) * limits.chunkChars >= WORKFLOW_PAYLOAD_LIMITS.inputBytes) {
        throw new WorkbenchError("WORKBENCH_WORKFLOW_INPUT_INVALID", "附件正文超过运行输入容量上限。");
      }
      return [inputKey, this.readBlob(file.id, true).toString("utf8")] as const;
    });
    const resolved = { ...inputs, ...Object.fromEntries(textInputs) };
    try { assertWorkflowInputBudget(resolved); }
    catch (error) {
      if (error instanceof WorkflowResourceLimitError) throw new WorkbenchError("WORKBENCH_WORKFLOW_INPUT_INVALID", error.message);
      throw error;
    }
    return resolved;
  }

  private boundFile(sessionId: string, id: string) {
    this.repository.session(sessionId);
    const entry = this.repository.messageFile(sessionId, id);
    if (!entry?.turnId) throw new WorkbenchError("WORKBENCH_ATTACHMENT_NOT_FOUND", "该会话没有已发送的附件。", 404);
    return entry;
  }
  private blob(id: string, text = false) { return join(this.root, `${id}${text ? ".txt" : ".blob"}`); }
  private readBlob(id: string, text = false) {
    try { return readFileSync(this.blob(id, text)); }
    catch { throw new WorkbenchError("WORKBENCH_ATTACHMENT_NOT_FOUND", "找不到附件原件。", 404); }
  }
  private removeBlobs(id: string) {
    rmSync(this.blob(id), { force: true });
    rmSync(this.blob(id, true), { force: true });
  }
}
