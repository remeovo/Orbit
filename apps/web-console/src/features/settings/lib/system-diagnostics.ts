import { ApiRequestError, requestJson } from "../../../api/client";

/** 桌面宿主提供固定操作，普通 Web 工作台没有该接口。 */
export type DesktopDiagnostics = {
  locations(): Promise<{ workspace: string; logPath: string }>;
  openWorkspace(): Promise<boolean>;
  openLog(): Promise<boolean>;
};

declare global {
  interface Window { orbitDesktopDiagnostics?: DesktopDiagnostics }
}

export type SystemConnectionStatus = "checking" | "ready" | "unavailable" | "unknown";
export type SystemConnections = { bff: SystemConnectionStatus; runtime: SystemConnectionStatus };

/** 分别探测 BFF 和 Runtime。BFF 不可达时无法判断 Runtime 的状态。 */
export async function checkSystemConnections(signal: AbortSignal): Promise<SystemConnections> {
  const probe = (path: string) => requestJson<{ ok: boolean; ready?: boolean }>(path, {
    cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
  });
  try {
    if ((await probe("/api/healthz")).ok !== true) return { bff: "unavailable", runtime: "unknown" };
  } catch {
    signal.throwIfAborted();
    return { bff: "unavailable", runtime: "unknown" };
  }
  try {
    const result = await probe("/api/readyz");
    return { bff: "ready", runtime: result.ready === true ? "ready" : "unknown" };
  } catch (error) {
    signal.throwIfAborted();
    return { bff: "ready", runtime: error instanceof ApiRequestError && error.status === 503 ? "unavailable" : "unknown" };
  }
}
