import { fork } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { desktopHost } from "./endpoint.mjs";
import { captureServiceLog } from "./service-log.mjs";

/** 控制桌面服务子进程，并区分预期停机与意外退出。 */
export function startDesktopWorker({ resources, workspace, logPath, token, verifyRestoredWorkspace, onFailure }) {
  const path = [process.env.PATH, join(homedir(), ".docker", "bin"), "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin"].filter(Boolean).join(delimiter);
  const child = fork(join(resources, "runtime", "src", "services.mjs"), verifyRestoredWorkspace ? ["--verify-restored-workspace"] : [], {
    execPath: join(resources, "node"), execArgv: [], cwd: workspace,
    env: { ...process.env, PATH: path, ORBIT_DESKTOP_WINDOW_TOKEN: token }, stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  const logClosed = captureServiceLog(child, logPath).catch(error => {
    console.error(`Orbit 无法写入服务日志（${logPath}）`, error);
  });
  let ready = false;
  let stopping = false;
  const exited = new Promise(resolve => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", () => { if (!child.pid) resolve({ code: 1, signal: null }); });
  });
  const origin = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("等待本机 Orbit 服务启动超时。")), 45_000);
    child.once("error", error => { clearTimeout(timeout); reject(error); });
    child.once("exit", code => {
      clearTimeout(timeout);
      const error = new Error(`本机 Orbit 服务已停止（${code ?? "已终止"}）。`);
      if (ready && !stopping) void logClosed.then(() => onFailure(error));
      reject(error);
    });
    child.once("message", message => {
      clearTimeout(timeout);
      if (message?.error) { reject(new Error(message.error)); return; }
      const url = URL.parse(message?.origin ?? "");
      if (!url || url.protocol !== "http:" || url.hostname !== desktopHost || !url.port || url.origin !== message.origin) {
        reject(new Error("Orbit 服务返回的本机地址无效。"));
        return;
      }
      ready = true;
      resolve(message.origin);
    });
  });
  return {
    origin,
    async stop() {
      if (!stopping) {
        stopping = true;
        const deadline = setTimeout(() => child.kill("SIGKILL"), 10_000);
        void exited.then(() => clearTimeout(deadline));
        if (child.connected) child.disconnect();
      }
      const { code, signal } = await exited;
      await logClosed;
      return code === 0 && signal === null;
    },
  };
}
