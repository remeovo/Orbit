import { ipcMain, shell } from "electron";
import { studioPath } from "./endpoint.mjs";

/** 从当前工作台主框架打开宿主管理的固定路径。 */
export function registerDesktopDiagnostics(window, origin, { workspace, logPath }) {
  const channel = "orbit:diagnostics";
  const contents = window.webContents;
  ipcMain.handle(channel, async (event, action) => {
    const frame = event.senderFrame;
    const url = frame && URL.parse(frame.url);
    if (event.sender !== contents || !frame || frame !== contents.mainFrame || url?.origin !== origin || url.pathname !== studioPath) {
      throw new Error("Desktop diagnostics require the Orbit workbench window");
    }
    if (action === "locations") return { workspace, logPath };
    if (action === "open-workspace") return (await shell.openPath(workspace)) === "";
    if (action === "open-log") return (await shell.openPath(logPath)) === "";
    throw new Error("Unknown desktop diagnostics action");
  });
  window.once("closed", () => ipcMain.removeHandler(channel));
}
