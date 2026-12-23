import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter, type FileEntry } from "@zip.js/zip.js";
import { readSkillFrontmatter } from "@orbit/runtime-contracts/skill-frontmatter";
import { isPortableSkillTextPath, type OrganizationTextSkillPackage } from "@orbit/runtime-contracts";
import { UserInputError } from "../../lib/errors/error-factory";

const textLimit = 1024 * 1024;
// Reserve space for entry names, ZIP headers and the central directory.
const archiveLimit = textLimit + 64 * 1024;
const fileLimit = 128 * 1024;
const maxSkillIdLength = 80;
const skillIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const pathPattern = /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*(?:\/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)*$/;

/** Read the standard Agent Skills metadata without interpreting skill instructions. */
export function readSkillHeader(content: string) {
  const metadata = readSkillFrontmatter(content);
  if (!metadata || metadata.name.length > maxSkillIdLength || !skillIdPattern.test(metadata.name) || !metadata.description) {
    throw new UserInputError("SKILL.md 需要包含有效的 YAML name 和 description。");
  }
  return { id: metadata.name, description: metadata.description };
}

/** Preview a single text skill at the ZIP root or inside one enclosing folder. */
export async function readSkillZip(blob: Blob) {
  if (blob.size > archiveLimit) throw new UserInputError("技能 ZIP 不能超过 1088 KiB。");
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  try {
    const entries: FileEntry[] = [];
    const names = new Set<string>();
    let count = 0, declaredSize = 0;
    for await (const entry of reader.getEntriesGenerator()) {
      const path = entry.directory ? entry.filename.replace(/\/$/, "") : entry.filename;
      const fileType = (entry.unixMode ?? 0) & 0o170000;
      if (++count > 128 || path.length > maxSkillIdLength + 1 + 160 || !pathPattern.test(path) || entry.symlink || entry.encrypted
        || (fileType && fileType !== (entry.directory ? 0o040000 : 0o100000))) {
        throw new UserInputError("技能 ZIP 包含不支持的路径、文件类型或过多条目。");
      }
      const key = path.toLowerCase();
      if (names.has(key)) throw new UserInputError(`技能 ZIP 包含重复路径 ${path}。`);
      names.add(key);
      if (entry.directory) continue;
      declaredSize += entry.uncompressedSize;
      if (entries.length >= 32 || entry.uncompressedSize > fileLimit || declaredSize > textLimit) {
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
      if (!entry.filename.startsWith(root) || !isPortableSkillTextPath(path)) throw new UserInputError(`当前只支持说明型技能文本，无法导入 ${entry.filename}。`);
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
          if (bytes > fileLimit || actualSize > textLimit) throw new UserInputError("技能 ZIP 的正文超过大小限制。");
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
  if (id.length > maxSkillIdLength || !skillIdPattern.test(id)) throw new UserInputError("技能包 ID 无效。");
  validateSkillZipText(files);
  const writer = new ZipWriter(new BlobWriter("application/zip"), { useWebWorkers: false, level: 0 });
  try {
    for (const file of files) {
      if (!isPortableSkillTextPath(file.path)) throw new UserInputError(`无法导出技能文件 ${file.path}。`);
      await writer.add(`${id}/${file.path}`, new TextReader(file.content));
    }
  } catch (error) {
    await writer.close();
    throw error;
  }
  return writer.close();
}

/** Check the limits shared by portable archive export and local authoring. */
export function validateSkillZipText(files: OrganizationTextSkillPackage["files"]) {
  if (files.length > 32) throw new UserInputError("技能包最多包含 32 个文件（含 skill.json）。");
  const encoder = new TextEncoder();
  let total = 0;
  for (const file of files) {
    const bytes = encoder.encode(file.content).length;
    if (bytes > fileLimit) throw new UserInputError(`${file.path} 超过单文件限制 128 KiB。`);
    total += bytes;
  }
  if (total > textLimit) throw new UserInputError("技能包正文合计不能超过 1 MiB。");
}
