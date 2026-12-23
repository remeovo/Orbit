import { useEffect, useState } from "react";
import { WorkspaceBackupPanel } from "./WorkspaceBackupPanel";
import { Button } from "../../../components/beui/components/motion/button/base";
import { checkSystemConnections, type DesktopDiagnostics, type SystemConnections, type SystemConnectionStatus } from "../lib/system-diagnostics";

const connectionLabels = {
  bff: { checking: "正在检查 BFF", ready: "BFF 可用", unavailable: "BFF 无法连接", unknown: "BFF 状态未知" },
  runtime: { checking: "正在检查 Runtime", ready: "Runtime 就绪", unavailable: "Runtime 未就绪", unknown: "Runtime 状态未知" },
};
const connectionTone: Record<SystemConnectionStatus, string> = { checking: "amber", ready: "green", unavailable: "red", unknown: "" };
const streams = { connecting: ["正在连接", "amber"], connected: ["已连接", "green"], disconnected: ["未连接", "red"] };

/** 从独立探针显示服务状态，桌面路径由 Electron 主进程提供。 */
export function SystemDiagnosticsPanel({ streamState, sessionCount }: {
  streamState: keyof typeof streams;
  sessionCount: number;
}) {
  const [checks, setChecks] = useState(0);
  const [connections, setConnections] = useState<SystemConnections>({ bff: "checking", runtime: "checking" });
  const desktop = typeof window === "undefined" ? undefined : window.orbitDesktopDiagnostics;
  const [locations, setLocations] = useState<Awaited<ReturnType<DesktopDiagnostics["locations"]>>>();
  const [locationError, setLocationError] = useState("");
  const [openError, setOpenError] = useState("");
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    void checkSystemConnections(request.signal).then(status => {
      if (!request.signal.aborted) setConnections(status);
    }, () => undefined); // 切换页面时由 cleanup 中止检查。
    return () => request.abort();
  }, [checks]);
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void desktop.locations().then(result => { if (active) setLocations(result); }, () => {
      if (active) setLocationError("无法读取桌面数据和日志位置。");
    });
    return () => { active = false; };
  }, [desktop]);
  const open = async (location: "workspace" | "log") => {
    if (!desktop || opening) return;
    setOpenError("");
    setOpening(true);
    try {
      const opened = await (location === "workspace" ? desktop.openWorkspace() : desktop.openLog());
      if (opened) return;
    } catch {
      // 桌面系统错误可能带有本机路径，只在页面展示对应操作结果。
    } finally { setOpening(false); }
    setOpenError(location === "workspace" ? "无法打开数据目录。" : "无法打开日志。");
  };
  const [streamLabel, streamTone] = streams[streamState];
  return <section className="set-card" aria-label="系统诊断">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">连接状态</h3>
      <Button variant="outline" size="sm" disabled={connections.bff === "checking"} onClick={() => {
        setConnections({ bff: "checking", runtime: "checking" });
        setChecks(count => count + 1);
      }}>重新检查</Button>
    </div>
    <dl aria-live="polite">
      {(["bff", "runtime"] as const).map(service => <div className="kv" key={service}>
        <dt className="k">{service === "bff" ? "BFF 连接" : "Agent Runtime"}</dt>
        <dd><span className={`pill ${connectionTone[connections[service]]}`}><span className="d" aria-hidden="true" />{connectionLabels[service][connections[service]]}</span></dd>
      </div>)}
      <div className="kv"><dt className="k">SSE 连接</dt><dd><span className={`pill ${streamTone}`}><span className="d" aria-hidden="true" />{streamLabel}</span></dd></div>
      <div className="kv"><dt className="k">历史会话</dt><dd className="v">{sessionCount}</dd></div>
    </dl>
    {desktop ? <div className="mt-4 grid gap-3">
      <h3 className="text-sm font-semibold">本机文件</h3>
      {locations ? <dl className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0"><dt>数据目录</dt><dd className="break-all font-mono text-xs text-muted-foreground">{locations.workspace}</dd></div>
          <Button variant="outline" size="sm" disabled={opening} onClick={() => void open("workspace")}>打开数据目录</Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0"><dt>服务日志</dt><dd className="break-all font-mono text-xs text-muted-foreground">{locations.logPath}</dd></div>
          <Button variant="outline" size="sm" disabled={opening} onClick={() => void open("log")}>打开日志</Button>
        </div>
      </dl> : !locationError ? <p role="status">正在读取文件位置…</p> : null}
      {openError || locationError ? <p role="alert" className="text-sm text-destructive">{openError || locationError}</p> : null}
    </div> : null}
    {desktop ? <WorkspaceBackupPanel desktop={desktop} /> : null}
  </section>;
}
