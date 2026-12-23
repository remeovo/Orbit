import { app, BrowserWindow, dialog } from "electron";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { startDesktopWorker } from "./desktop-worker.mjs";
import { createWorkbenchWindow, openWorkbench, showStartupWindow } from "./window.mjs";
import { registerDesktopDiagnostics } from "./diagnostics.mjs";
import { createWorkspaceOperations } from "./workspace-operations.mjs";
import { recoverWorkspaceRestore } from "./workspace-restore.mjs";

const dataRoot = app.commandLine.getSwitchValue("user-data-dir") || join(app.getPath("appData"), "Orbit Workbench");
mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
app.setPath("userData", dataRoot);
const logPath = join(dataRoot, "services.log");
const workspace = join(dataRoot, "workspace");
const token = randomBytes(32).toString("hex");
const shutdown = new AbortController();
let worker, boot, origin, workspaceOperations;
let showingFailure = false;

async function startServices() {
  await recoverWorkspaceRestore(workspace);
  if (shutdown.signal.aborted) return;
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  const startWorker = verifyRestoredWorkspace => {
    const service = startDesktopWorker({ resources: join(process.resourcesPath, "orbit"), workspace, logPath, token, verifyRestoredWorkspace,
      async onFailure(error) {
        await workspaceOperations?.pending?.catch(() => {});
        if (worker === service) void showFailure(error);
      },
    });
    return service;
  };
  worker = startWorker();
  origin = await worker.origin;
  workspaceOperations = createWorkspaceOperations({
    workspace, appVersion: app.getVersion(), signal: shutdown.signal, port: new URL(origin).port,
    stopService: () => worker.stop(), onFailure: error => void showFailure(error),
    async startService({ verifyRestoredWorkspace } = {}) {
      worker = startWorker(verifyRestoredWorkspace);
      if (await worker.origin !== origin) throw new Error("工作台服务地址已变化，请重启 Orbit。");
    },
  });
}

async function presentWorkbench() {
  if (!boot || shutdown.signal.aborted || showingFailure) return;
  const existing = BrowserWindow.getAllWindows()[0];
  if (existing) {
    if (existing.isMinimized()) existing.restore();
    if (existing.isVisible()) existing.focus();
    return;
  }
  const window = createWorkbenchWindow(dataRoot);
  window.webContents.on("render-process-gone", (_event, details) => {
    void showFailure(new Error(`Orbit 窗口已停止响应（${details.reason}）。`));
  });
  try {
    if (!origin || workspaceOperations.pending) await showStartupWindow(window);
    await boot;
    // 关闭旧窗口后立即重开时，等备份或恢复完成再连接工作区。
    await workspaceOperations?.pending?.catch(() => {});
    if (window.isDestroyed() || shutdown.signal.aborted || showingFailure) return;
    registerDesktopDiagnostics(window, origin, {
      workspace, logPath, signal: shutdown.signal, backup: workspaceOperations.backup,
      async restore(path, confirm) {
        const result = await workspaceOperations.restore(path, confirm);
        if (result.status === "restored" && !shutdown.signal.aborted && !window.isDestroyed()) window.webContents.reloadIgnoringCache();
        return result;
      },
    });
    await openWorkbench(window, origin, token);
    if (!window.isDestroyed() && !window.isVisible()) window.show();
  } catch (error) {
    if (!window.isDestroyed()) void showFailure(error);
  }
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
  const present = () => void presentWorkbench().catch(showFailure);
  app.on("activate", present);
  app.on("second-instance", present);
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
  app.on("before-quit", event => {
    if (!boot) return;
    event.preventDefault();
    if (shutdown.signal.aborted) return;
    shutdown.abort();
    void (async () => {
      await workspaceOperations?.pending?.catch(() => {});
      if (worker) await worker.stop();
      else await boot.catch(() => {});
      boot = undefined;
      setImmediate(() => app.quit());
    })();
  });
  void app.whenReady().then(() => {
    boot = startServices();
    void boot.catch(showFailure);
    present();
  }).catch(showFailure);
}
