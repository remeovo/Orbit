import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { _electron as electron } from "playwright";
import { startModelProvider } from "../../agent-cli/test/fixtures/model-provider.ts";
import { verifyProductActions } from "./product-actions.mjs";
import { verifyDesktopBackup } from "./backup-smoke.mjs";
import { createWorkflowSchedule, verifyWorkflowSchedule, verifyScheduleAfterRestart } from "./workflow-schedules-smoke.mjs";
import { launchRunCenterFixtures, runCenterModelPrompt, verifyWorkflowRunCenter } from "./workflow-run-center-smoke.mjs";

const executablePath = fileURLToPath(new URL(`../dist/Orbit-darwin-${process.arch}/Orbit.app/Contents/MacOS/Orbit`, import.meta.url));
const profile = await mkdtemp(join(tmpdir(), "orbit-desktop-release-"));
const args = [`--user-data-dir=${profile}`];
const backgroundPrompt = "关闭窗口后继续执行";
const backgroundReply = "后台任务已完成";
const backgroundStarted = Promise.withResolvers();
const finishBackground = Promise.withResolvers();
const runCenterStarted = Promise.withResolvers();
const finishRunCenter = Promise.withResolvers();
const provider = await startModelProvider({ textOnly: true, async text(body) {
  const messages = JSON.stringify(body.messages);
  if (messages.includes(runCenterModelPrompt)) {
    runCenterStarted.resolve();
    await finishRunCenter.promise;
    return "Workflow 后台任务已完成";
  }
  if (messages.includes(backgroundPrompt)) {
    backgroundStarted.resolve();
    await finishBackground.promise;
    return backgroundReply;
  }
  return messages.includes("桌面 CSV 汇总")
    ? JSON.stringify({ operation: "sum", group: "region", measure: "sales" }) : "本机模型验收完成";
} });
const env = { ...process.env, PATH: "/usr/bin:/bin", MODEL_ID: "", MODEL_CONFIG_FILE: "", MODEL_PROVIDER: "", OPENAI_API_KEY: "", OPENAI_BASE_URL: "" };
let app;
try {
  app = await electron.launch({ executablePath, args, env, timeout: 30_000 });
  let page = await app.firstWindow();
  if (page.url().startsWith("file:")) {
    await page.getByRole("status").getByText("正在启动本机工作台…").waitFor();
    assert.equal(await page.locator("img").evaluate(image => image.complete && image.naturalWidth > 0), true);
    if (process.env.ORBIT_DESKTOP_STARTUP_SCREENSHOT) await page.screenshot({ path: process.env.ORBIT_DESKTOP_STARTUP_SCREENSHOT });
  }
  const input = page.getByRole("textbox", { name: "消息", exact: true });
  await input.fill("首次启动检查");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.getByText("请先在「模型配置」中添加可用模型。", { exact: true }).waitFor();
  assert.equal(provider.requests.length, 0);

  await page.getByRole("button", { name: "模型配置", exact: true }).click();
  await page.getByRole("button", { name: "添加模型", exact: true }).click();
  const form = page.getByRole("region", { name: "添加模型配置" });
  await form.locator("#connection-format").click();
  await page.getByRole("option", { name: "其他服务 · OpenAI 兼容" }).click();
  await form.getByLabel("模型 ID", { exact: true }).fill("desktop-maturity-model");
  await form.locator("#connection-url").fill(provider.baseUrl);
  await form.getByLabel("API Key", { exact: true }).fill("desktop-fixture-key");
  await form.getByRole("button", { name: "保存配置", exact: true }).click();
  const saved = page.getByRole("article").filter({ hasText: "desktop-maturity-model" });
  await saved.getByText("API Key 已配置", { exact: false }).waitFor();
  assert.equal(provider.requests.length, 0);
  await saved.getByRole("button", { name: "测试连接", exact: true }).click();
  await page.getByText(/基础文本生成可用/).waitFor();
  assert.equal(provider.requests.length, 1);
  const catalog = await page.evaluate(async () => (await fetch("/api/model-connections")).json());
  assert.equal(JSON.stringify(catalog).includes("desktop-fixture-key"), false);
  const [{ reference }] = catalog.connections;

  await page.getByRole("button", { name: "主页", exact: true }).click();
  await input.fill("模型连接失败检查");
  provider.state.statusCode = 403;
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.getByText(/主助手未完整完成本轮|主助手执行失败/).first().waitFor();
  await page.getByRole("button", { name: "停止生成", exact: true }).waitFor({ state: "hidden" });

  provider.state.statusCode = 200;
  provider.state.hold = true;
  await input.fill("取消流式回复检查");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const stop = page.getByRole("button", { name: "停止生成", exact: true });
  await stop.waitFor();
  for (let remaining = 100; provider.requests.length < 3 && remaining > 0; remaining--) await delay(50);
  assert.equal(provider.requests.length, 3);
  await stop.click();
  await page.getByText("本轮已停止。", { exact: true }).waitFor();
  for (let remaining = 100; provider.state.abortedHolds === 0 && remaining > 0; remaining--) await delay(50);
  assert.equal(provider.state.abortedHolds, 1);

  provider.state.hold = false;
  await input.fill("错误和取消后继续使用");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.getByText("本机模型验收完成", { exact: true }).waitFor();
  await stop.waitFor({ state: "hidden" });
  assert.equal(provider.requests.length, 4);
  assert.ok(provider.requests.every(request => request.headers.authorization === "Bearer desktop-fixture-key"));

  await verifyProductActions(page, reference, Boolean(env.ORBIT_AGENT_SPACE_IMAGE_ID));

  const schedule = await createWorkflowSchedule(page);

  const portFile = join(profile, "workspace", "desktop-port.txt");
  const origin = new URL(page.url()).origin;
  const originalPort = await readFile(portFile, "utf8");
  await promisify(execFile)(executablePath, args, { env, timeout: 10_000 });
  assert.equal(await readFile(portFile, "utf8"), originalPort);
  assert.equal(app.windows().length, 1);

  const servicePids = () => execFileSync("ps", ["-axo", "pid=,ppid=,args="], { encoding: "utf8" })
    .trim().split("\n").map(line => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(row => row && Number(row[2]) === app.process().pid && row[3].endsWith("/runtime/src/services.mjs"))
    .map(row => Number(row[1]));
  const runtimePids = servicePids();
  assert.equal(runtimePids.length, 1);
  await page.getByRole("button", { name: "主页", exact: true }).click();
  await input.fill(backgroundPrompt);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await Promise.race([backgroundStarted.promise, delay(10_000, undefined, { ref: false }).then(() => assert.fail("后台模型请求未到达"))]);
  const failedRun = await launchRunCenterFixtures(page, reference);
  await Promise.race([runCenterStarted.promise, delay(10_000, undefined, { ref: false }).then(() => assert.fail("Workflow 后台模型请求未到达"))]);
  const windowClosed = page.waitForEvent("close");
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
  await windowClosed;
  assert.deepEqual(servicePids(), runtimePids);
  assert.equal((await fetch(`${origin}/api/healthz`)).status, 403);
  finishBackground.resolve();
  finishRunCenter.resolve();
  const reopenedWindow = app.waitForEvent("window", { timeout: 10_000 });
  await app.evaluate(({ app: desktop, BrowserWindow }) => {
    if (BrowserWindow.getAllWindows().length !== 0) throw new Error("窗口应已关闭");
    desktop.emit("activate", {}, false);
    desktop.emit("activate", {}, true);
  });
  page = await reopenedWindow;
  await page.waitForURL(`${origin}/studio`);
  const session = page.getByRole("list", { name: "最近对话" }).getByText("模型连接失败检查", { exact: true });
  await session.click();
  await page.getByText(backgroundReply, { exact: true }).waitFor();
  assert.equal(app.windows().length, 1);
  assert.deepEqual(servicePids(), runtimePids);
  assert.equal(await page.evaluate(async () => (await window.orbitDesktopDiagnostics.locations()).workspace), join(profile, "workspace"));
  console.log("关闭窗口与重开验收通过。后台模型请求完成，窗口重开后可读到结果，服务进程保持不变。");
  const scheduledRun = await verifyWorkflowSchedule(page, schedule);
  await verifyWorkflowRunCenter(page, failedRun);

  // 记录调用的原生对话框，实际杀掉本次启动的子进程，避免人工关闭测试对话框。
  const resultPath = join(profile, "failure.json");
  await app.evaluate(({ dialog }, path) => {
    dialog.showMessageBox = async options => {
      const { writeFileSync } = process.getBuiltinModule("node:fs");
      writeFileSync(path, JSON.stringify(options));
      return { response: 1 };
    };
  }, resultPath);
  const exited = app.waitForEvent("close");
  process.kill(runtimePids[0], "SIGKILL");
  await exited;
  const failure = JSON.parse(await readFile(resultPath, "utf8"));
  assert.match(failure.detail, /本机 Orbit 服务已停止/);
  assert.ok(failure.detail.includes(join(profile, "services.log")));
  assert.deepEqual(failure.buttons, ["重新启动 Orbit", "退出"]);
  app = undefined;
  await assert.rejects(fetch(`${origin}/api/healthz`));
  const beforeReopen = provider.requests.length;
  app = await electron.launch({ executablePath, args, env, timeout: 30_000 });
  const reopened = await app.firstWindow();
  await reopened.waitForURL(`${origin}/studio`);
  await verifyScheduleAfterRestart(reopened, schedule.id, scheduledRun);
  await reopened.getByRole("list", { name: "最近对话" }).getByText("模型连接失败检查", { exact: true }).click();
  await reopened.getByText("本机模型验收完成", { exact: true }).waitFor();
  assert.equal(provider.requests.length, beforeReopen);
  await verifyDesktopBackup({ app, page: reopened, profile, executablePath, env, modelReference: reference });
  app = undefined;
  console.log("桌面验收通过。覆盖首次配置、模型测试、失败与取消恢复、单实例及后台崩溃提示。");
} catch (error) {
  const log = await readFile(join(profile, "services.log"), "utf8").catch(() => "");
  if (log) console.error(log);
  throw error;
} finally {
  finishRunCenter.resolve();
  finishBackground.resolve();
  await app?.close();
  await provider.close();
  await rm(profile, { recursive: true, force: true });
}
