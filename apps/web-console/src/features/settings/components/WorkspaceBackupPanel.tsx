import { useState } from "react";
import { Button } from "../../../components/beui/components/motion/button/base";
import type { DesktopDiagnostics, DesktopBackupResult } from "../lib/system-diagnostics";

/** 通过桌面宿主选择位置、创建与校验备份。 */
export function WorkspaceBackupPanel({ desktop }: { desktop: DesktopDiagnostics }) {
  const [operation, setOperation] = useState<"create" | "verify">();
  const [result, setResult] = useState<DesktopBackupResult>();
  const run = async (action: "create" | "verify") => {
    if (operation) return;
    setResult(undefined);
    setOperation(action);
    try { setResult(await (action === "create" ? desktop.createBackup() : desktop.verifyBackup())); }
    catch { setResult({ status: "failed", message: "无法完成操作。请重试或查看服务日志。" }); }
    finally { setOperation(undefined); }
  };
  return <section className="mt-5 grid gap-3 border-t border-border pt-4" aria-label="工作区备份">
    <h3 className="text-sm font-semibold">工作区备份</h3>
    <p className="text-sm text-muted-foreground">备份 Agent、Workflow、对话和技能。请先保存编辑并结束正在运行的任务，创建备份会暂时重启本机服务。恢复后需要重新配置模型密钥。</p>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" disabled={Boolean(operation)} onClick={() => void run("create")}>创建备份</Button>
      <Button variant="outline" size="sm" disabled={Boolean(operation)} onClick={() => void run("verify")}>校验备份</Button>
    </div>
    {operation ? <p role="status">{operation === "create" ? "正在创建并校验备份…" : "正在校验备份…"}</p> : null}
    {result?.status === "complete" ? <div role="status" className="grid gap-1 text-sm">
      <p>备份校验通过 · {result.fileCount} 个文件</p>
      <p className="break-all font-mono text-xs text-muted-foreground">{result.path}</p>
    </div> : null}
    {result?.status === "failed" ? <p role="alert" className="text-sm text-destructive">{result.message}</p> : null}
  </section>;
}
