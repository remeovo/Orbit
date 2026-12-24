import assert from "node:assert/strict";
import { mkdtemp, mkdir, open, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createWorkspaceBackup, verifyWorkspaceBackup } from "../src/workspace-backup.mjs";
import { recoverWorkspaceRestore, restoreWorkspace } from "../src/workspace-restore.mjs";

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

for (const path of [".data/workflows/workflows.sqlite", ".runtime/mastra/v1/workflow-runs.sqlite", ".runtime/mastra/v1/agent-runs.sqlite"]) {
  test(`备份并恢复 ${basename(path)} 中已提交的 WAL 数据`, async t => {
    const { workspace, destination } = await fixture(t);
    const source = new DatabaseSync(join(workspace, path));
    try {
      source.exec("pragma journal_mode=wal; create table fixture(value); insert into fixture values ('committed')");
      const backup = await createWorkspaceBackup(workspace, destination, "1.2.3");
      assert.deepEqual((await readdir(join(backup.path, "workspace", dirname(path)))).filter(file => file.startsWith(basename(path))), [basename(path)]);
      const restored = await restoreWorkspace({ workspace, backupPath: backup.path, port: "34124",
        confirm: async () => true, stopService: async () => true, startService: async () => {},
      });
      assert.equal(restored.status, "restored");
      const database = new DatabaseSync(join(workspace, path), { readOnly: true });
      try { assert.equal(database.prepare("select value from fixture").get().value, "committed"); }
      finally { database.close(); }
    } finally { source.close(); }
  });
}

test("备份校验及早拒绝超大的清单文件", async t => {
  const { destination } = await fixture(t);
  const manifest = await open(join(destination, "orbit-backup.json"), "w");
  try { await manifest.truncate(64 * 1024 * 1024); }
  finally { await manifest.close(); }
  await assert.rejects(verifyWorkspaceBackup(destination), /清单超过 32 MiB/);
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

async function restoreFixture(t) {
  const { workspace, destination, write } = await fixture(t);
  const session = ".sessions/session_one.jsonl";
  await write(session, "backup");
  const backup = await createWorkspaceBackup(workspace, destination, "1.2.3");
  await write(session, "current");
  await write(".runtime/model-connections/key", "current secret");
  const calls = [];
  const options = { workspace, backupPath: backup.path, port: "34124",
    confirm: async summary => { calls.push("confirm"); assert.equal(summary.appVersion, "1.2.3"); return true; },
    stopService: async () => { calls.push("stop"); return true; },
    startService: async () => { calls.push("start"); },
  };
  return { options, session, calls, backup };
}

test("恢复只使用已校验的暂存副本，并保留恢复前的工作区与密钥", async t => {
  const { options, session, calls, backup } = await restoreFixture(t);
  const confirm = options.confirm;
  options.confirm = async summary => {
    await confirm(summary);
    // 用户确认期间，外部备份发生变化，恢复仍使用已经校验的副本。
    await writeFile(join(backup.path, "workspace", session), "changed after verification");
    return true;
  };
  const result = await restoreWorkspace(options);
  assert.equal(result.status, "restored");
  assert.match(basename(result.previousWorkspace), /^workspace-before-restore-/);
  assert.deepEqual(calls, ["confirm", "stop", "start"]);
  assert.equal(await readFile(join(options.workspace, session), "utf8"), "backup");
  assert.equal(await readFile(join(options.workspace, "desktop-port.txt"), "utf8"), "34124");
  assert.equal(await readFile(join(result.previousWorkspace, session), "utf8"), "current");
  const secret = ".runtime/model-connections/key";
  assert.equal(await readFile(join(result.previousWorkspace, secret), "utf8"), "current secret");
  await assert.rejects(readFile(join(options.workspace, secret)), { code: "ENOENT" });
  await recoverWorkspaceRestore(options.workspace);
  assert.equal(await readFile(join(options.workspace, session), "utf8"), "backup");
});

test("取消和校验失败不会停止服务或替换工作区", async t => {
  const { options, calls, session, backup } = await restoreFixture(t);
  options.confirm = async () => { calls.push("cancel"); return false; };
  assert.deepEqual(await restoreWorkspace(options), { status: "canceled" });
  await writeFile(join(backup.path, "workspace", session), "invalid contents");
  assert.match((await restoreWorkspace(options)).message, /校验失败/);
  assert.deepEqual(calls, ["cancel"]);
  assert.equal(await readFile(join(options.workspace, session), "utf8"), "current");
  assert.deepEqual((await readdir(dirname(options.workspace))).sort(), ["backups", "workspace"]);
});

test("候选工作区无法启动时恢复原工作区并重新启动服务", async t => {
  const { options, calls, session } = await restoreFixture(t);
  const started = [];
  options.startService = async flags => {
    const content = await readFile(join(options.workspace, session), "utf8");
    started.push(content);
    if (content === "backup") {
      assert.deepEqual(flags, { verifyRestoredWorkspace: true });
      throw new Error("fixture startup failure");
    }
    assert.equal(flags, undefined);
  };
  assert.match((await restoreWorkspace(options)).message, /已切回/);
  assert.deepEqual(calls, ["confirm", "stop", "stop"]);
  assert.deepEqual(started, ["backup", "current"]);
  assert.deepEqual((await readdir(dirname(options.workspace))).sort(), ["backups", "workspace"]);
});

for (const switched of [false, true]) {
  test(`异常退出后恢复原工作区（候选${switched ? "已" : "未"}切入）`, async t => {
    const { options, session, backup } = await restoreFixture(t);
    const pending = join(dirname(options.workspace), ".workspace-restore");
    await mkdir(pending);
    await rename(options.workspace, join(pending, "previous"));
    await rename(join(backup.path, "workspace"), switched ? options.workspace : join(pending, "workspace"));
    await recoverWorkspaceRestore(options.workspace);
    assert.equal(await readFile(join(options.workspace, session), "utf8"), "current");
    assert.deepEqual((await readdir(dirname(options.workspace))).sort(), ["backups", "workspace"]);
  });
}
