import { app, BrowserWindow, dialog } from "electron";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { startDesktopWorker } from "./desktop-worker.mjs";
import { openWorkbench, showStartupWindow } from "./window.mjs";
import { registerDesktopDiagnostics } from "./diagnostics.mjs";
import { createWorkspaceBackup } from "./workspace-backup.mjs";

const dataRoot = app.commandLine.getSwitchValue("user-data-dir") || join(app.getPath("appData"), "Orbit Workbench");
mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
app.setPath("userData", dataRoot);
const logPath = join(dataRoot, "services.log");
const workspace = join(dataRoot, "workspace");
let worker;
let quitting = false;
let waitingForWorker = false;
let showingFailure = false;
let backingUp;

async function start() {
  const window = await showStartupWindow();
  if (quitting) return;
  window.webContents.on("render-process-gone", (_event, details) => {
    void showFailure(new Error(`Orbit 窗口已停止响应（${details.reason}）。`));
  });
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("hex");
  const startWorker = () => startDesktopWorker({ resources: join(process.resourcesPath, "orbit"), workspace, logPath, token,
    onFailure: error => void showFailure(error),
  });
  worker = startWorker();
  const origin = await worker.origin;
  if (quitting || showingFailure) return;
  const backup = reference => {
    backingUp = (async () => {
      try {
        if (!await worker.stop()) throw new Error("本机服务未能正常停止，未创建备份。");
        return await createWorkspaceBackup(workspace, reference, app.getVersion());
      } finally {
        if (!quitting) {
          try {
            worker = startWorker();
            if (await worker.origin !== origin) throw new Error("工作台服务地址已变化，请重启 Orbit。");
          } catch (error) { void showFailure(error); }
        }
      }
    })();
    return backingUp.finally(() => { backingUp = undefined; });
  };
  registerDesktopDiagnostics(window, origin, { workspace, logPath, backup });
  await openWorkbench(window, origin, token);
}

async function showFailure(error) {
  if (quitting || showingFailure) return;
  showingFailure = true;
  try {
    const { response } = await dialog.showMessageBox({
      type: "error", title: "Orbit", message: "Orbit 无法继续运行",
      detail: `${error.message}\n\n服务日志：${logPath}`,
      buttons: ["重新启动 Orbit", "退出"], defaultId: 0, cancelId: 1,
    });
    if (response === 0 && !quitting) app.relaunch();
  } finally { app.quit(); }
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
    if (!worker) return;
    event.preventDefault();
    if (waitingForWorker) return;
    waitingForWorker = true;
    const exit = async () => {
      await worker?.stop();
      worker = undefined;
      setImmediate(() => app.quit());
    };
    if (backingUp) void backingUp.then(exit, exit);
    else void exit();
  });
  app.whenReady().then(start).catch(showFailure);
}
