import { app, BrowserWindow, dialog } from "electron";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { startDesktopWorker } from "./desktop-worker.mjs";
import { openWorkbench, showStartupWindow } from "./window.mjs";
import { registerDesktopDiagnostics } from "./diagnostics.mjs";
import { createWorkspaceBackup } from "./workspace-backup.mjs";
import { recoverWorkspaceRestore, restoreWorkspace } from "./workspace-restore.mjs";

const dataRoot = app.commandLine.getSwitchValue("user-data-dir") || join(app.getPath("appData"), "Orbit Workbench");
mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
app.setPath("userData", dataRoot);
const logPath = join(dataRoot, "services.log");
const workspace = join(dataRoot, "workspace");
let worker;
const shutdown = new AbortController();
let waitingForWorker = false;
let showingFailure = false;
let workspaceOperation;

async function start() {
  const window = await showStartupWindow();
  if (shutdown.signal.aborted) return;
  window.webContents.on("render-process-gone", (_event, details) => {
    void showFailure(new Error(`Orbit 窗口已停止响应（${details.reason}）。`));
  });
  await recoverWorkspaceRestore(workspace);
  if (shutdown.signal.aborted) return;
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("hex");
  const startWorker = verifyRestoredWorkspace => {
    const service = startDesktopWorker({ resources: join(process.resourcesPath, "orbit"), workspace, logPath, token, verifyRestoredWorkspace,
      async onFailure(error) {
        // 恢复期间可能已切回原工作区，仅报告当前服务的异常退出。
        await workspaceOperation?.catch(() => {});
        if (worker === service) void showFailure(error);
      },
    });
    return service;
  };
  worker = startWorker();
  const origin = await worker.origin;
  if (shutdown.signal.aborted || showingFailure) return;
  const stopService = () => worker.stop();
  const startService = async ({ verifyRestoredWorkspace } = {}) => {
    worker = startWorker(verifyRestoredWorkspace);
    if (await worker.origin !== origin) throw new Error("工作台服务地址已变化，请重启 Orbit。");
  };
  const withWorkspaceOperation = action => (...args) => {
    workspaceOperation = action(...args);
    return workspaceOperation.finally(() => { workspaceOperation = undefined; });
  };
  const backup = withWorkspaceOperation(async reference => {
    try {
      if (!await stopService()) throw new Error("本机服务未能正常停止，未创建备份。");
      return await createWorkspaceBackup(workspace, reference, app.getVersion());
    } finally {
      if (!shutdown.signal.aborted) {
        try { await startService(); }
        catch (error) { void showFailure(error); }
      }
    }
  });
  const restore = withWorkspaceOperation(async (backupPath, confirm) => {
    try {
      const result = await restoreWorkspace({ workspace, backupPath, confirm, port: new URL(origin).port, stopService, startService });
      if (result.status === "restored" && !shutdown.signal.aborted && !window.isDestroyed()) window.webContents.reloadIgnoringCache();
      return result;
    } catch (error) {
      if (error instanceof AggregateError) {
        console.error("Desktop workspace restore rollback failed", error);
        void showFailure(error);
      }
      throw error;
    }
  });
  registerDesktopDiagnostics(window, origin, { workspace, logPath, backup, restore, signal: shutdown.signal });
  await openWorkbench(window, origin, token);
}

async function showFailure(error) {
  if (shutdown.signal.aborted || showingFailure) return;
  showingFailure = true;
  try {
    const { response } = await dialog.showMessageBox({
      type: "error", title: "Orbit", message: "Orbit 无法继续运行",
      detail: `${error.message}\n\n服务日志：${logPath}`,
      buttons: ["重新启动 Orbit", "退出"], defaultId: 0, cancelId: 1,
    });
    if (response === 0 && !shutdown.signal.aborted) app.relaunch();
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
    shutdown.abort();
    if (!worker) return;
    event.preventDefault();
    if (waitingForWorker) return;
    waitingForWorker = true;
    const exit = async () => {
      await worker?.stop();
      worker = undefined;
      setImmediate(() => app.quit());
    };
    if (workspaceOperation) void workspaceOperation.then(exit, exit);
    else void exit();
  });
  app.whenReady().then(start).catch(showFailure);
}
