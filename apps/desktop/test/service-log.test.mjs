import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { captureServiceLog } from "../src/service-log.mjs";

async function fixture(t, source) {
  const directory = await mkdtemp(join(tmpdir(), "orbit-service-log-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "services.log");
  const script = join(directory, "worker.cjs");
  await writeFile(script, source);
  return { path, script };
}

test("后台进程的大量输出滚动保留最新两份，退出后可读到最后的输出", async t => {
  const { script, path } = await fixture(t, `
    process.stdout.write("a".repeat(8 * 1024));
    process.stdout.write("b".repeat(8 * 1024));
    process.stdout.write("c".repeat(4 * 1024), () => {
      process.stdout.write("finished\\n");
      process.disconnect();
    });
  `);
  const child = fork(script, [], { execArgv: [], stdio: ["ignore", "pipe", "pipe", "ipc"] });
  await captureServiceLog(child, path, 8 * 1024);
  const current = await readFile(path, "utf8");
  const previous = await readFile(`${path}.1`, "utf8");
  assert.equal(previous, "b".repeat(8 * 1024));
  assert.equal(current, `${"c".repeat(4 * 1024)}finished\n`);
});

test("旧版超大的日志在接收新输出前完整归档", async t => {
  const { script, path } = await fixture(t, 'process.stderr.write("restarted\\n"); process.disconnect();');
  const legacy = "old".repeat(4096);
  await writeFile(path, legacy);
  const child = fork(script, [], { execArgv: [], stdio: ["ignore", "pipe", "pipe", "ipc"] });
  await captureServiceLog(child, path, 8 * 1024);
  assert.equal(await readFile(path, "utf8"), "restarted\n");
  assert.equal(await readFile(`${path}.1`, "utf8"), legacy);
});


test("日志无法写入时继续排空输出，避免后台进程受阻", { timeout: 5_000 }, async t => {
  const { script, path } = await fixture(t, 'process.stdout.write("x".repeat(1024 * 1024), () => process.disconnect());');
  await mkdir(path);
  const child = fork(script, [], { execArgv: [], stdio: ["ignore", "pipe", "pipe", "ipc"] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const exited = once(child, "exit");
  await assert.rejects(captureServiceLog(child, path), { code: "EISDIR" });
  assert.deepEqual(await exited, [0, null]);
});
