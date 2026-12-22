import { BrowserWindow, shell } from "electron";
import { desktopAuthorization, studioPath } from "./endpoint.mjs";

/** 只给工作台窗口发往本机 BFF 的请求添加桌面访问凭据。 */
export async function openWorkbench(origin, token) {
  const window = new BrowserWindow({
    title: "Orbit", width: 1440, height: 940, minWidth: 820, minHeight: 580,
    show: false, backgroundColor: "#f6f5f4",
    webPreferences: { partition: "persist:orbit-workbench", sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const contents = window.webContents;
  const contentsId = contents.id;
  const partition = contents.session;
  partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  partition.setPermissionCheckHandler(() => false);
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
  window.on("closed", () => partition.webRequest.onBeforeSendHeaders(null));
  await window.loadURL(`${origin}${studioPath}`);
  window.show();
  return window;
}
