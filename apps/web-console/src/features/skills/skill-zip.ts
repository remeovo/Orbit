import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter, type FileEntry } from "@zip.js/zip.js";
import { parseDocument } from "yaml";
import type { OrganizationTextSkillPackage } from "@orbit/runtime-contracts";
import { UserInputError } from "../../lib/errors/error-factory";

export const SKILL_ZIP_LIMIT = 1024 * 1024;
const fileLimit = 128 * 1024;
const skillIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const pathPattern = /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*(?:\/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)*$/;

/** Read the standard Agent Skills metadata without interpreting skill instructions. */
export function readSkillHeader(content: string) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1];
  if (!header) throw new UserInputError("SKILL.md 需要包含 YAML 描述区。");
  const document = parseDocument(header, { schema: "failsafe" });
  const id = document.get("name");
  const description = document.get("description");
  if (document.errors.length || typeof id !== "string" || id.length > 64 || !skillIdPattern.test(id)
    || typeof description !== "string" || !description.trim()) {
    throw new UserInputError("SKILL.md 需要有效的 name 和 description。");
  }
  return { id, description: description.trim() };
}

function textPath(path: string) {
  return path.length <= 160 && pathPattern.test(path) && !/^scripts(?:\/|$)/i.test(path)
    && (/\.(md|txt|json)$/i.test(path) || /^(LICENSE|NOTICE)$/i.test(path));
}

/** Preview a single text skill at the ZIP root or inside one enclosing folder. */
export async function readSkillZip(blob: Blob) {
  if (blob.size > SKILL_ZIP_LIMIT) throw new UserInputError("技能 ZIP 不能超过 1 MiB。");
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  try {
    const entries: FileEntry[] = [];
    const names = new Set<string>();
    let count = 0, declaredSize = 0;
    for await (const entry of reader.getEntriesGenerator()) {
      const path = entry.directory ? entry.filename.replace(/\/$/, "") : entry.filename;
      const fileType = (entry.unixMode ?? 0) & 0o170000;
      if (++count > 128 || path.length > 225 || !pathPattern.test(path) || entry.symlink || entry.encrypted
        || (fileType && fileType !== (entry.directory ? 0o040000 : 0o100000))) {
        throw new UserInputError("技能 ZIP 包含不支持的路径、文件类型或过多条目。");
      }
      const key = path.toLowerCase();
      if (names.has(key)) throw new UserInputError(`技能 ZIP 包含重复路径 ${path}。`);
      names.add(key);
      if (entry.directory) continue;
      declaredSize += entry.uncompressedSize;
      if (entries.length >= 32 || entry.uncompressedSize > fileLimit || declaredSize > SKILL_ZIP_LIMIT) {
        throw new UserInputError("技能 ZIP 最多包含 32 个文件，单文件 128 KiB，正文合计 1 MiB。");
      }
      entries.push(entry);
    }
    const roots = entries.filter(entry => /^(?:[^/]+\/)?SKILL\.md$/.test(entry.filename));
    if (roots.length !== 1) throw new UserInputError("请选择只包含一个 SKILL.md 根目录的技能 ZIP。");
    const root = roots[0].filename.slice(0, -"SKILL.md".length);
    const files: OrganizationTextSkillPackage["files"] = [];
    const paths = new Set(entries.map(entry => entry.filename.toLowerCase()));
    let actualSize = 0;
    for (const entry of entries) {
      const path = entry.filename.slice(root.length);
      if (!entry.filename.startsWith(root) || !textPath(path)) throw new UserInputError(`当前只支持说明型技能文本，无法导入 ${entry.filename}。`);
      const segments = entry.filename.toLowerCase().split("/");
      while (segments.length > 1) {
        segments.pop();
        if (paths.has(segments.join("/"))) throw new UserInputError(`技能 ZIP 包含文件与目录冲突 ${entry.filename}。`);
      }
      let bytes = 0, content = "";
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      await entry.getData(new WritableStream<Uint8Array>({
        write(chunk) {
          bytes += chunk.byteLength;
          actualSize += chunk.byteLength;
          if (bytes > fileLimit || actualSize > SKILL_ZIP_LIMIT) throw new UserInputError("技能 ZIP 的正文超过大小限制。");
          content += decoder.decode(chunk, { stream: true });
        },
        close() { content += decoder.decode(); },
      }), { checkSignature: true, useWebWorkers: false });
      files.push({ path, content });
    }
    return { ...readSkillHeader(files.find(file => file.path === "SKILL.md")!.content), files };
  } catch (error) {
    if (error instanceof UserInputError) throw error;
    throw new UserInputError("无法读取技能 ZIP，请检查压缩包和 UTF-8 文件内容。");
  } finally { await reader.close(); }
}

/** Create a portable archive from the exact files of a fixed version. */
export async function writeSkillZip(id: string, files: OrganizationTextSkillPackage["files"]) {
  if (!skillIdPattern.test(id)) throw new UserInputError("技能包 ID 无效。");
  const writer = new ZipWriter(new BlobWriter("application/zip"), { useWebWorkers: false, level: 0 });
  try {
    for (const file of files) {
      if (!textPath(file.path)) throw new UserInputError(`无法导出技能文件 ${file.path}。`);
      await writer.add(`${id}/${file.path}`, new TextReader(file.content));
    }
  } catch (error) {
    await writer.close();
    throw error;
  }
  return writer.close();
}
