import { fork, type ChildProcess } from "node:child_process";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath } from "node:url";

const WORKER = "--local-runtime-worker";
const REPLACEMENT = "--local-runtime-replacement";
const HEARTBEAT_MS = 1_000;
const HEARTBEAT_TIMEOUT_MS = 8_000;
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 8_000;
const STABLE_WORKER_MS = 30_000;

type WorkerMessage = { type: "ready"; port: number } | { type: "heartbeat" };

/** 在 CLI 中启用持久化本地 Runtime 的进程接管；嵌入式宿主仍自行管理生命周期。 */
export async function runLocalRuntimeSupervisor(entry: string, start: (replacement: boolean) => Promise<number>): Promise<void> {
  if (process.argv.includes(WORKER)) {
    if (!process.send || !process.connected) throw new Error("Local Runtime worker requires supervisor IPC");
    process.once("disconnect", () => process.exit(1));
    const port = await start(process.argv.includes(REPLACEMENT));
    const send = (message: WorkerMessage) => process.send!(message, error => {
      if (error) process.exit(1);
    });
    send({ type: "ready", port });
    setInterval(() => send({ type: "heartbeat" }), HEARTBEAT_MS).unref();
    return;
  }

  let stopping = false;
  let stopCurrent: (() => void) | undefined;
  const stop = () => {
    stopping = true;
    stopCurrent?.();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    let replacement = false;
    while (!stopping) {
      const child = fork(fileURLToPath(entry), replacement ? [WORKER, REPLACEMENT] : [WORKER], {
        stdio: ["inherit", "inherit", "inherit", "ipc"],
      });
      const monitor = monitorWorker(child, replacement);
      stopCurrent = monitor.stop;
      const uptime = await monitor.exited;
      // 等到退出已被系统确认，SQLite 锁才可由接替进程获取。
      if (stopping) return;
      if (uptime === undefined || (replacement && uptime < STABLE_WORKER_MS)) {
        throw new Error("Local Runtime worker failed to start or repeatedly exited; check worker logs");
      }
      replacement = true;
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

function monitorWorker(child: ChildProcess, replacement: boolean) {
  let readyAt: number | undefined;
  let ending = false;
  let deadline: NodeJS.Timeout;
  const resetDeadline = (ms: number) => {
    clearTimeout(deadline);
    deadline = setTimeout(() => {
      console.info(JSON.stringify({ event: readyAt === undefined ? "runtime.worker.start_timeout" : "runtime.worker.heartbeat_timeout", pid: child.pid }));
      ending = true;
      child.kill("SIGKILL");
    }, ms);
  };
  const exited = new Promise<number | undefined>(resolve => {
    child.on("message", (message: WorkerMessage) => {
      if (ending) return;
      if (message.type === "ready" && readyAt === undefined && Number.isInteger(message.port)) {
        readyAt = performance.now();
        console.info(JSON.stringify({ event: "runtime.worker.ready", pid: child.pid, port: message.port, replacement }));
        resetDeadline(HEARTBEAT_TIMEOUT_MS);
      } else if (message.type === "heartbeat" && readyAt !== undefined) {
        resetDeadline(HEARTBEAT_TIMEOUT_MS);
      }
    });
    child.on("error", error => console.error(error));
    child.once("close", (code, signal) => {
      clearTimeout(deadline);
      console.info(JSON.stringify({ event: "runtime.worker.exited", pid: child.pid, code, signal }));
      resolve(readyAt === undefined ? undefined : performance.now() - readyAt);
    });
  });
  resetDeadline(START_TIMEOUT_MS);
  return {
    exited,
    stop() {
      if (ending) return;
      ending = true;
      clearTimeout(deadline);
      child.kill("SIGTERM");
      deadline = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
    },
  };
}
