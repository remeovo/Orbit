const { contextBridge, ipcRenderer } = require("electron");

// 启动状态页使用 file:。只有本机工作台主页面需要诊断入口。
if (process.isMainFrame && location.protocol === "http:" && location.hostname === "127.0.0.1" && location.pathname === "/studio") {
  contextBridge.exposeInMainWorld("orbitDesktopDiagnostics", {
    locations: () => ipcRenderer.invoke("orbit:diagnostics", "locations"),
    openWorkspace: () => ipcRenderer.invoke("orbit:diagnostics", "open-workspace"),
    createBackup: () => ipcRenderer.invoke("orbit:diagnostics", "create-backup"),
    verifyBackup: () => ipcRenderer.invoke("orbit:diagnostics", "verify-backup"),
    restoreBackup: () => ipcRenderer.invoke("orbit:diagnostics", "restore-backup"),
    openLog: () => ipcRenderer.invoke("orbit:diagnostics", "open-log"),
  });
}
