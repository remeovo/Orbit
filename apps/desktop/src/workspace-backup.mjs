import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

const manifestName = "orbit-backup.json";
const manifestMaxBytes = 32 * 1024 * 1024;
const registryDatabase = ".data/registry/registry.sqlite";
const requiredDatabases = [".data/workflows/workflows.sqlite", ".runtime/mastra/v1/mastra.db", registryDatabase];
const databases = [...requiredDatabases, ".data/store.json.sqlite", ".runtime/mastra/v1/workflow-runs.sqlite", ".runtime/mastra/v1/agent-runs.sqlite"];
const modelCatalog = ".runtime/model-connections/connections.json";
const skillFiles = path => !path.split("/").some(part => part.startsWith(".staging-"));
const fileTrees = new Map([
  [".data/skills/custom", skillFiles],
  [".data/skills/remote", skillFiles],
  [".data/registry/packages", path => path.endsWith(".json")],
  [".sessions", path => /^session_[^/]+\.jsonl?$/.test(path)],
  [".runtime/mastra/v1/mappings", path => path.endsWith(".json")],
  [".runtime/mastra/v1/events", path => path.endsWith(".jsonl")],
]);
const regularFiles = [".data/store.json", ".runtime/mastra/v1/runtime-metadata.json", modelCatalog];

function inside(root, path) {
  const difference = relative(root, path);
  return !isAbsolute(difference) && difference !== ".." && !difference.startsWith(`..${sep}`);
}

function portablePath(path) {
  return typeof path === "string" && !/[\\\u0000-\u001f]/.test(path) && path.split("/").every(part => part && part !== "." && part !== "..");
}

function supportedFile(path) {
  return portablePath(path) && (databases.includes(path) || regularFiles.includes(path)
    || [...fileTrees].some(([root, accepts]) => path.startsWith(`${root}/`) && accepts(path.slice(root.length + 1))));
}

async function statEntry(path) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() && !stat.isDirectory()) throw new Error("备份目录包含符号链接或特殊文件。");
    return stat;
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

// 从工作区根逐级检查，避免固定路径中的父目录绕过文件类型检查。
async function sourceFile(root, path) {
  let current = root;
  const parts = path.split("/");
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const stat = await statEntry(current);
    if (!stat) return undefined;
    if (index === parts.length - 1) {
      if (!stat.isFile()) throw new Error(`备份所需路径不是文件：${path}`);
      return current;
    }
    if (!stat.isDirectory()) throw new Error(`备份所需路径不是目录：${path}`);
  }
}

async function* filesUnder(root, prefix = "") {
  for (const entry of (await readdir(join(root, prefix))).sort()) {
    const path = prefix ? `${prefix}/${entry}` : entry;
    const stat = await statEntry(join(root, path));
    if (stat?.isDirectory()) yield* filesUnder(root, path);
    else if (stat?.isFile()) yield path;
    else throw new Error("读取备份数据时文件发生变化。");
  }
}

async function inspectFile(root, path) {
  const file = join(root, path);
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(file)) { hash.update(chunk); bytes += chunk.length; }
  return { path, bytes, sha256: hash.digest("hex") };
}

async function copyPrivate(from, to) {
  await mkdir(dirname(to), { recursive: true, mode: 0o700 });
  await copyFile(from, to, constants.COPYFILE_EXCL);
  await chmod(to, 0o600);
}

async function copyDatabase(workspace, destination, path) {
  const source = await sourceFile(workspace, path);
  if (!source) {
    if (requiredDatabases.includes(path)) throw new Error(`工作区缺少数据库：${path}`);
    return;
  }
  const target = join(destination, path);
  await copyPrivate(source, target);
  for (const suffix of ["-wal", "-journal"]) {
    const sidecar = await sourceFile(workspace, path + suffix);
    if (sidecar) await copyPrivate(sidecar, target + suffix);
  }
  const database = new DatabaseSync(target);
  try {
    // 在副本归并 WAL，保留已提交事务并生成独立的数据库文件。
    if (database.prepare("pragma journal_mode=delete").get().journal_mode !== "delete") throw new Error(`无法归并数据库：${path}`);
    if (path === registryDatabase) {
      const update = database.prepare("update skill_versions set package_path=? where skill_id=? and version=?");
      for (const row of database.prepare("select skill_id,version,package_path,package_sha256 from skill_versions").all()) {
        const file = basename(row.package_path);
        const portable = `${row.skill_id}/${row.version}/${file}`;
        if (!portablePath(portable) || ![`${row.package_sha256}.json`, "package.json"].includes(file)
          || !await sourceFile(workspace, `.data/registry/packages/${portable}`)) {
          throw new Error("技能仓库的包路径无法迁移。");
        }
        if (portable !== row.package_path) update.run(portable, row.skill_id, row.version);
      }
    }
    if (database.prepare("pragma quick_check").all().some(row => row.quick_check !== "ok")) throw new Error(`数据库校验失败：${path}`);
  } finally { database.close(); }
}

async function copyModelCatalog(source, target) {
  const catalog = JSON.parse(await readFile(source, "utf8"));
  if (!Array.isArray(catalog)) throw new Error("模型目录格式无效。");
  const fields = { id: "string", reference: "string", name: "string", provider: "string", modelId: "string", baseUrl: "string",
    createdAt: "number", deletedAt: "number", supportsTools: "boolean", contextWindowTokens: "number" };
  const records = catalog.map(entry => ({ ...Object.fromEntries(Object.entries(fields)
    .filter(([key, type]) => typeof entry?.[key] === type).map(([key]) => [key, entry[key]])), hasApiKey: false }));
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await writeFile(target, JSON.stringify(records), { mode: 0o600 });
}

/** 将停止写入的工作区备份到用户所选目录，校验成功才发布成品。 */
export async function createWorkspaceBackup(workspace, parent, appVersion) {
  workspace = await realpath(workspace);
  parent = await realpath(parent);
  if (inside(workspace, parent)) throw new Error("请在工作区之外选择备份位置。");
  const createdAt = new Date().toISOString();
  const path = join(parent, `Orbit 备份 ${createdAt.slice(0, 19).replaceAll(":", "-")}-${randomUUID().slice(0, 8)}`);
  const stage = await mkdtemp(join(parent, ".orbit-backup-"));
  try {
    const destination = join(stage, "workspace");
    for (const database of databases) await copyDatabase(workspace, destination, database);
    for (const file of regularFiles) {
      const source = await sourceFile(workspace, file);
      if (!source) continue;
      if (file === modelCatalog) await copyModelCatalog(source, join(destination, file));
      else await copyPrivate(source, join(destination, file));
    }
    for (const [root, accepts] of fileTrees) {
      const subtree = join(workspace, root);
      if (!await statEntry(subtree)) continue;
      if (await realpath(subtree) !== subtree) throw new Error("工作区数据路径包含符号链接。");
      for await (const local of filesUnder(subtree)) {
        const file = `${root}/${local}`;
        if (!accepts(local)) continue;
        if (!supportedFile(file)) throw new Error("工作区含有无法备份的文件路径。");
        await copyPrivate(join(workspace, file), join(destination, file));
      }
    }
    await writeFile(join(stage, manifestName), backupManifest(destination, appVersion, createdAt), { mode: 0o600, flush: true });
    const summary = await verifyWorkspaceBackup(stage);
    await rename(stage, path);
    return { ...summary, path };
  } finally { await rm(stage, { recursive: true, force: true }); }
}

async function* backupManifest(workspace, appVersion, createdAt) {
  yield `{"version":1,"appVersion":${JSON.stringify(appVersion)},"createdAt":${JSON.stringify(createdAt)},"files":[\n`;
  let separator = "";
  for await (const file of filesUnder(workspace)) {
    yield separator + JSON.stringify(await inspectFile(workspace, file));
    separator = ",\n";
  }
  yield "\n]}\n";
}

async function inspectWorkspaceBackup(path, destination) {
  const manifestPath = join(path, manifestName);
  const manifestInfo = (await statEntry(path))?.isDirectory() ? await statEntry(manifestPath) : undefined;
  if (!manifestInfo?.isFile()) throw new Error("请选择包含 Orbit 备份清单的文件夹。");
  if (manifestInfo.size > manifestMaxBytes) throw new Error("Orbit 备份清单超过 32 MiB。");
  let raw;
  try {
    const chunks = [];
    for await (const chunk of createReadStream(manifestPath, { end: manifestMaxBytes })) chunks.push(chunk);
    raw = Buffer.concat(chunks);
  } catch { throw new Error("无法读取 Orbit 备份清单。"); }
  if (raw.length > manifestMaxBytes) throw new Error("Orbit 备份清单超过 32 MiB。");
  let manifest;
  try { manifest = JSON.parse(raw.toString("utf8")); }
  catch { throw new Error("无法读取 Orbit 备份清单。"); }
  if (manifest?.version !== 1 || typeof manifest.appVersion !== "string" || typeof manifest.createdAt !== "string" || !Number.isFinite(Date.parse(manifest.createdAt)) || !Array.isArray(manifest.files)) {
    throw new Error("Orbit 备份清单的版本或格式无效。");
  }
  const files = new Map();
  for (const file of manifest.files) {
    if (!supportedFile(file?.path) || files.has(file.path) || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || !/^[a-f0-9]{64}$/.test(file.sha256)) {
      throw new Error("Orbit 备份清单含有无效的文件记录。");
    }
    files.set(file.path, file);
  }
  if (!requiredDatabases.every(file => files.has(file))) throw new Error("备份缺少必需的数据库。");
  const workspace = resolve(path, "workspace");
  if (!(await statEntry(workspace))?.isDirectory()) throw new Error("备份缺少工作区目录。");
  for await (const file of filesUnder(workspace)) {
    const expected = files.get(file);
    if (!expected) throw new Error("备份文件与清单不一致。");
    if (destination) {
      const source = await sourceFile(workspace, file);
      if (!source) throw new Error("备份文件与清单不一致，部分文件已丢失。");
      await copyPrivate(source, join(destination, file));
    }
    const actual = await inspectFile(destination ?? workspace, file);
    if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) throw new Error(`备份校验失败：${file}`);
    files.delete(file);
  }
  if (files.size) throw new Error("备份文件与清单不一致，部分文件已丢失。");
  return { path, appVersion: manifest.appVersion, createdAt: manifest.createdAt, fileCount: manifest.files.length };
}

/** 校验清单与工作区副本的文件集合、大小和摘要，读取时不修改备份。 */
export async function verifyWorkspaceBackup(path) {
  return inspectWorkspaceBackup(path);
}

/** 在独立目录复制清单中的文件，并校验实际将要恢复的内容。 */
export async function stageWorkspaceBackup(path, destination) {
  await mkdir(destination, { mode: 0o700 });
  const summary = await inspectWorkspaceBackup(path, destination);
  for (const path of databases) {
    const file = await sourceFile(destination, path);
    if (!file) continue;
    const database = new DatabaseSync(file, { readOnly: true });
    try {
      if (database.prepare("pragma journal_mode").get().journal_mode !== "delete"
        || database.prepare("pragma quick_check").all().some(row => row.quick_check !== "ok")) {
        throw new Error(`数据库校验失败：${path}`);
      }
    } finally { database.close(); }
  }
  return summary;
}
