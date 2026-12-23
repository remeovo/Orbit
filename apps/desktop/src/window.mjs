import { BrowserWindow, nativeTheme, screen, shell } from "electron";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { desktopAuthorization, studioPath } from "./endpoint.mjs";
import { loadWindowBounds, saveWindowBounds } from "./window-placement.mjs";

const minimumSize = { width: 820, height: 580 };

/** 创建独立隔离的工作台窗口，以便应用后台可用时重新打开。 */
export function createWorkbenchWindow(dataRoot) {
  const boundsPath = join(dataRoot, "window-bounds.json");
  const primary = screen.getPrimaryDisplay();
  const workAreas = [primary.workArea, ...screen.getAllDisplays().filter(display => display.id !== primary.id).map(display => display.workArea)];
  const bounds = loadWindowBounds(boundsPath, workAreas, minimumSize);
  const window = new BrowserWindow({
    title: "Orbit", width: 1440, height: 940, ...bounds, minWidth: minimumSize.width, minHeight: minimumSize.height,
    show: false, backgroundColor: nativeTheme.shouldUseDarkColors ? "#171717" : "#f6f5f4",
    webPreferences: {
      partition: "persist:orbit-workbench", sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: fileURLToPath(new URL("diagnostics-preload.cjs", import.meta.url)),
    },
  });
  // 有些启动被取消时窗口尚未显示，保留上次实际使用的布局。
  window.once("show", () => window.on("close", () => saveWindowBounds(boundsPath, window.getNormalBounds())));
  return window;
}

/** 本机服务尚未就绪时显示随应用打包的状态页。 */
export async function showStartupWindow(window) {
  await window.loadFile(fileURLToPath(new URL("startup/index.html", import.meta.url)));
  if (!window.isDestroyed()) window.show();
}

/** 只给工作台窗口发往本机 BFF 的请求添加桌面访问凭据。 */
export async function openWorkbench(window, origin, token) {
  const contents = window.webContents;
  const contentsId = contents.id;
  const partition = contents.session;
  // 回复和画布复制只需要净化后的剪贴板写入权限。
  const canWriteClipboard = (requester, permission, requestingOrigin, details) =>
    permission === "clipboard-sanitized-write" && requester?.id === contentsId
    && requestingOrigin === origin && details.isMainFrame;
  partition.setPermissionCheckHandler(canWriteClipboard);
  partition.setPermissionRequestHandler((requester, permission, callback, details) => {
    callback(canWriteClipboard(requester, permission, URL.parse(details.requestingUrl ?? "")?.origin, details));
  });
  partition.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, callback) => {
    if (details.webContentsId === contentsId && new URL(details.url).origin === origin) {
      details.requestHeaders[desktopAuthorization] = `Bearer ${token}`;
    }
    callback({ requestHeaders: details.requestHeaders });
  });
  const openExternal = url => {
    const target = new URL(url);
    if (["http:", "https:"].includes(target.protocol)) void shell.openExternal(target.href).catch(console.error);
  };
  const checkNavigation = (event, url) => {
    if (new URL(url).origin === origin) return;
    event.preventDefault();
    openExternal(url);
  };
  contents.on("will-navigate", checkNavigation);
  // 重定向也受同一窗口边界约束，但无须为后台跳转打开浏览器。
  contents.on("will-redirect", (event, url) => { if (new URL(url).origin !== origin) event.preventDefault(); });
  contents.setWindowOpenHandler(({ url }) => {
    if (new URL(url).origin === origin) void contents.loadURL(url).catch(console.error);
    else openExternal(url);
    return { action: "deny" };
  });
  window.once("closed", () => {
    partition.webRequest.onBeforeSendHeaders(null);
    partition.setPermissionCheckHandler(null);
    partition.setPermissionRequestHandler(null);
  });
  await window.loadURL(`${origin}${studioPath}`);
}
