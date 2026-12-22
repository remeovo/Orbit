import { app, BrowserWindow, dialog } from "electron";
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { openWorkbench } from "./window.mjs";
import { desktopHost } from "./endpoint.mjs";

const dataRoot = app.commandLine.getSwitchValue("user-data-dir") || join(app.getPath("appData"), "Orbit Workbench");
mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
app.setPath("userData", dataRoot);
const logPath = join(dataRoot, "services.log");
let worker;
let quitting = false;
let waitingForWorker = false;

async function start() {
  const resources = join(process.resourcesPath, "orbit");
  const workspace = join(dataRoot, "workspace");
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("hex");
  // Finder 启动的应用通常只继承系统 PATH，补充常见的用户命令和 Docker Desktop 目录。
  const path = [process.env.PATH, join(homedir(), ".docker", "bin"), "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin"].filter(Boolean).join(delimiter);
  const log = openSync(logPath, "a", 0o600);
  try {
    worker = fork(join(resources, "runtime", "src", "services.mjs"), [], {
      execPath: join(resources, "node"), execArgv: [], cwd: workspace,
      env: { ...process.env, PATH: path, ORBIT_DESKTOP_WINDOW_TOKEN: token }, stdio: ["ignore", log, log, "ipc"],
    });
  } finally { closeSync(log); }
  const origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("等待本机 Orbit 服务启动超时。")), 45_000);
    worker.once("error", error => { clearTimeout(timeout); reject(error); });
    worker.once("exit", code => {
      clearTimeout(timeout);
      const error = new Error(`本机 Orbit 服务已停止（${code ?? "已终止"}）。`);
      if (BrowserWindow.getAllWindows().length && !quitting) showFailure(error);
      reject(error);
    });
    worker.once("message", message => {
      clearTimeout(timeout);
      if (message?.error) { reject(new Error(message.error)); return; }
      const url = URL.parse(message?.origin ?? "");
      if (!url || url.protocol !== "http:" || url.hostname !== desktopHost || !url.port || url.origin !== message.origin) {
        reject(new Error("Orbit 服务返回的本机地址无效。"));
        return;
      }
      resolve(message.origin);
    });
  });
  if (!quitting) await openWorkbench(origin, token);
}

function showFailure(error) {
  if (quitting) return;
  dialog.showErrorBox("Orbit 无法继续运行", `${error.message}\n\n服务日志：${logPath}`);
  app.quit();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", event => {
    quitting = true;
    if (!worker || worker.exitCode !== null || worker.signalCode !== null || !worker.pid) return;
    event.preventDefault();
    if (waitingForWorker) return;
    waitingForWorker = true;
    const deadline = setTimeout(() => worker.kill("SIGKILL"), 10_000);
    worker.once("exit", () => { clearTimeout(deadline); app.quit(); });
    if (worker.connected) worker.disconnect();
  });
  app.whenReady().then(start).catch(showFailure);
}
