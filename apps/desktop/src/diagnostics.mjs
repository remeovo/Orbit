import { dialog, ipcMain, shell } from "electron";
import { studioPath } from "./endpoint.mjs";
import { verifyWorkspaceBackup } from "./workspace-backup.mjs";

const backupActions = {
  "create-backup": { title: "选择备份保存位置", buttonLabel: "在此创建备份", failure: "未能创建备份。请检查保存位置、磁盘空间和服务日志。" },
  "verify-backup": { title: "选择要校验的 Orbit 备份", buttonLabel: "校验备份", failure: "备份校验失败。请确认文件夹完整，且选择了含 Orbit 备份清单的根目录。" },
  "restore-backup": { title: "选择要恢复的 Orbit 备份", buttonLabel: "选择备份", failure: "未能完成工作区恢复。请查看服务日志。" },
};

/** 从当前工作台主框架调用宿主管理的诊断与备份操作。 */
export function registerDesktopDiagnostics(window, origin, { workspace, logPath, backup, restore, signal }) {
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
    if (!Object.hasOwn(backupActions, action)) throw new Error("Unknown desktop diagnostics action");
    if (backupOperation) return { status: "failed", message: "已有工作区备份或恢复操作正在进行。" };
    const { title, buttonLabel, failure } = backupActions[action];
    backupOperation = true;
    const create = action === "create-backup";
    try {
      const selected = await dialog.showOpenDialog(window, {
        title, buttonLabel,
        properties: create ? ["openDirectory", "createDirectory"] : ["openDirectory"],
      });
      if (selected.canceled || !selected.filePaths[0] || window.isDestroyed() || signal.aborted) return { status: "canceled" };
      const path = selected.filePaths[0];
      if (action === "restore-backup") {
        const result = await restore(path, async ({ appVersion, createdAt, fileCount }) => {
          if (window.isDestroyed() || signal.aborted) return false;
          const { response } = await dialog.showMessageBox(window, {
            type: "warning", title: "恢复工作区", message: "用所选备份替换当前工作区？",
            detail: `备份时间：${new Date(createdAt).toLocaleString("zh-CN")}\nOrbit 版本：${appVersion}\n文件数：${fileCount}\n\n请先保存编辑、结束正在运行的任务，并确认备份来源可信。恢复会重启本机服务并保留原工作区。恢复后需要重新配置模型密钥。`,
            buttons: ["取消", "恢复工作区"], defaultId: 0, cancelId: 0, noLink: true, signal,
          });
          return response === 1 && !window.isDestroyed() && !signal.aborted;
        });
        if (result.status === "restored" && !window.isDestroyed() && !signal.aborted) {
          await dialog.showMessageBox(window, {
            type: "info", title: "恢复工作区", message: "工作区已恢复", signal,
            detail: `恢复前的工作区已保留在：\n${result.previousWorkspace}\n\n请在模型配置中重新填写所需的模型密钥。`,
          });
        }
        return result;
      }
      const result = await (create ? backup(path) : verifyWorkspaceBackup(path));
      return { status: "complete", ...result };
    } catch (error) {
      console.error("Desktop workspace operation failed", error);
      return { status: "failed", message: failure };
    } finally { backupOperation = false; }
  });
  window.once("closed", () => ipcMain.removeHandler(channel));
}
