import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { fetchWorkflowRun } from "../../api/index";
import { Drawer } from "../../components/beui/components/motion/drawer";
import { Button } from "../../components/beui/components/motion/button/base";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { AgentJsonResult } from "../agents/components/AgentJsonResult";
import { getErrorMessage } from "../../lib/errors/error-factory";

const statuses: Record<string, string> = { queued: "排队中", running: "执行中", waiting: "等待审批", succeeded: "通过", failed: "失败", cancelled: "已取消" };
/** 已关联运行只读详情；展开不会启动、恢复或重新测试 Agent。 */
export function WorkbenchRunDrawer({ runId, active, onClose }: { runId: string; active: boolean; onClose: () => void }) {
  const [run, setRun] = useState<Awaited<ReturnType<typeof fetchWorkflowRun>>>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!active) return;
    let closed = false, timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = await fetchWorkflowRun(runId); if (closed) return;
        setRun(next); setError("");
        if (["queued", "running"].includes(next.status)) timer = setTimeout(() => void load(), 800);
      } catch (cause) { if (!closed) setError(getErrorMessage(cause)); }
    }
    void load(); return () => { closed = true; clearTimeout(timer); };
  }, [runId, active, revision]);
  return <Drawer open={active} onOpenChange={open => { if (!open) onClose(); }} className="orbit-detail-drawer orbit-config-drawer" ariaLabel="运行详情" labels={{ close: "关闭结果" }}>
    <header className="orbit-drawer-header"><h2>运行详情 · {run ? statuses[run.status] ?? run.status : "读取中"}</h2><Button variant="ghost" size="icon" aria-label="关闭结果" onClick={onClose}><X size={18} /></Button></header>
    <div className="orbit-drawer-body grid content-start gap-4 break-words" data-drawer-no-drag>
      <p className="text-xs text-muted-foreground">运行 ID：{runId}</p>
      {error ? <ErrorNotice message={error} onRetry={() => setRevision(value => value + 1)} /> : null}
      {run?.error ? <p role="status">{run.error.message}（{run.error.code}）</p> : null}
      {run ? <section aria-label="节点执行状态"><h3>节点执行</h3><ul>{Object.values(run.nodeRuns).map(node => <li key={node.nodeId}>{node.nodeId} · {statuses[node.status] ?? node.status}{node.error ? ` · ${node.error.message}` : ""}</li>)}</ul>{run.status === "waiting" ? <p>运行等待审批，请在对应工作流页面处理。</p> : null}</section> : null}
      {run?.output !== undefined ? <AgentJsonResult value={run.output} /> : <p role="status">{run && ["queued", "running"].includes(run.status) ? "正在执行，自动读取最新结果…" : "尚无输出结果。"}</p>}
    </div>
  </Drawer>;
}
