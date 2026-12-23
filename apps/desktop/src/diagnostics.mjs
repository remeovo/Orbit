import { dialog, ipcMain, shell } from "electron";
import { studioPath } from "./endpoint.mjs";
import { verifyWorkspaceBackup } from "./workspace-backup.mjs";

/** 从当前工作台主框架打开宿主管理的固定路径。 */
export function registerDesktopDiagnostics(window, origin, { workspace, logPath, backup }) {
  const channel = "orbit:diagnostics";
  const contents = window.webContents;
  let backupOperation = false;
  ipcMain.handle(channel, async (event, action) => {
    const frame = event.senderFrame;
    const url = frame && URL.parse(frame.url);
    if (event.sender !== contents || !frame || frame !== contents.mainFrame || url?.origin !== origin || url.pathname !== studioPath) {
      throw new Error("Desktop diagnostics require the Orbit workbench window");
    }
    if (action === "locations") return { workspace, logPath };
    if (action === "open-workspace") return (await shell.openPath(workspace)) === "";
    if (action === "open-log") return (await shell.openPath(logPath)) === "";
    if (action !== "create-backup" && action !== "verify-backup") throw new Error("Unknown desktop diagnostics action");
    if (backupOperation) return { status: "failed", message: "已有备份操作正在进行。" };
    backupOperation = true;
    const create = action === "create-backup";
    try {
      const selected = await dialog.showOpenDialog(window, {
        title: create ? "选择备份保存位置" : "选择要校验的 Orbit 备份",
        buttonLabel: create ? "在此创建备份" : "校验备份",
        properties: create ? ["openDirectory", "createDirectory"] : ["openDirectory"],
      });
      if (selected.canceled || !selected.filePaths[0]) return { status: "canceled" };
      const result = await (create ? backup(selected.filePaths[0]) : verifyWorkspaceBackup(selected.filePaths[0]));
      return { status: "complete", ...result };
    } catch (error) {
      console.error("Desktop workspace backup failed", error);
      return { status: "failed", message: create ? "未能创建备份。请检查保存位置、磁盘空间和服务日志。" : "备份校验失败。请确认文件夹完整，且选择了含 Orbit 备份清单的根目录。" };
    } finally { backupOperation = false; }
  });
  window.once("closed", () => ipcMain.removeHandler(channel));
}
