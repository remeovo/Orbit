import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createWorkspaceBackup, verifyWorkspaceBackup } from "../src/workspace-backup.mjs";

async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(), "orbit-workspace-backup-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const workspace = join(temp, "workspace");
  const destination = join(temp, "backups");
  await mkdir(destination);
  const database = async path => {
    const file = join(workspace, path);
    await mkdir(dirname(file), { recursive: true });
    return new DatabaseSync(file);
  };
  (await database(".data/workflows/workflows.sqlite")).close();
  (await database(".runtime/mastra/v1/mastra.db")).close();
  const registry = await database(".data/registry/registry.sqlite");
  registry.exec("create table skill_versions(skill_id text,version text,package_path text,package_sha256 text)");
  const write = async (path, content) => {
    const file = join(workspace, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
    return file;
  };
  const pack = await write(".data/registry/packages/example/1.0.0/package.json", "{}");
  registry.prepare("insert into skill_versions values(?,?,?,?)").run("example", "1.0.0", pack, "fixture-hash");
  registry.close();
  return { workspace, destination, write };
}

test("备份保留业务数据库和资源，去除密钥，Registry 路径可以迁移", async t => {
  const { workspace, destination, write } = await fixture(t);
  await write(".env", "SECRET=excluded");
  await write(".runtime/model-connections/key", "excluded");
  await write(".runtime/model-connections/connections.json", JSON.stringify([
    { id: "sample", name: "Fixture", reference: "connection:sample", provider: "openai", modelId: "example", hasApiKey: true, encryptedKey: "excluded", createdAt: 1 },
  ]));
  await write(".sessions/session_one.jsonl", '{"event":"saved"}\n');
  await write(".data/skills/custom/example/1.0.0/SKILL.md", "Example");
  await write(".data/skills/custom/example/.staging-incomplete/partial.txt", "excluded");
  const result = await createWorkspaceBackup(workspace, destination, "1.2.3");
  const verification = await verifyWorkspaceBackup(result.path);
  assert.equal(verification.appVersion, "1.2.3");
  assert.equal(verification.fileCount, 7);
  assert.equal(await readFile(join(result.path, "workspace/.sessions/session_one.jsonl"), "utf8"), '{"event":"saved"}\n');
  const connection = JSON.parse(await readFile(join(result.path, "workspace/.runtime/model-connections/connections.json"), "utf8"))[0];
  assert.equal(connection.reference, "connection:sample");
  assert.equal(connection.hasApiKey, false);
  assert.equal(Object.hasOwn(connection, "encryptedKey"), false);
  assert.deepEqual(await readdir(join(result.path, "workspace/.runtime/model-connections")), ["connections.json"]);
  assert.ok(!(await readdir(join(result.path, "workspace"))).includes(".env"));
  const registry = new DatabaseSync(join(result.path, "workspace/.data/registry/registry.sqlite"), { readOnly: true });
  try { assert.equal(registry.prepare("select package_path from skill_versions").get().package_path, "example/1.0.0/package.json"); }
  finally { registry.close(); }
  await writeFile(join(result.path, "workspace/.sessions/session_one.jsonl"), "damaged");
  await assert.rejects(verifyWorkspaceBackup(result.path), /校验/);
});

test("备份归并 SQLite 已提交的 WAL，保留实际数据", async t => {
  const { workspace, destination } = await fixture(t);
  const path = ".data/workflows/workflows.sqlite";
  const source = new DatabaseSync(join(workspace, path));
  try {
    source.exec("pragma journal_mode=wal; create table fixture(value); insert into fixture values ('committed')");
    const result = await createWorkspaceBackup(workspace, destination, "1.2.3");
    const restored = new DatabaseSync(join(result.path, "workspace", path), { readOnly: true });
    try { assert.equal(restored.prepare("select value from fixture").get().value, "committed"); }
    finally { restored.close(); }
    assert.deepEqual(await readdir(join(result.path, "workspace/.data/workflows")), ["workflows.sqlite"]);
  } finally { source.close(); }
});

test("拒绝将备份放回工作区及复制符号链接，不留下半成品", async t => {
  const { workspace, destination, write } = await fixture(t);
  await assert.rejects(createWorkspaceBackup(workspace, workspace, "1.2.3"), /工作区/);
  const target = await write(".env", "excluded");
  const skills = join(workspace, ".data/skills/custom");
  await mkdir(skills, { recursive: true });
  await symlink(target, join(skills, "unsafe.txt"));
  await assert.rejects(createWorkspaceBackup(workspace, destination, "1.2.3"), /符号链接/);
  assert.deepEqual(await readdir(destination), []);
});
