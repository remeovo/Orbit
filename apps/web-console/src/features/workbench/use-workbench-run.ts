import { useEffect, useState } from "react";
import { fetchWorkflowRun } from "../../api/index";
import { getErrorMessage } from "../../lib/errors/error-factory";

export const workbenchRunStatuses = {
  queued: "排队中", running: "运行中", waiting: "等待审批", succeeded: "已完成", failed: "失败", cancelled: "已取消",
};

/** 只读取运行快照。仅活动运行会自动刷新，卸载或切出页面后停止请求。 */
export function useWorkbenchRun(runId: string, active: boolean) {
  const [run, setRun] = useState<Awaited<ReturnType<typeof fetchWorkflowRun>>>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!active) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const next = await fetchWorkflowRun(runId);
        if (closed) return;
        setRun(next);
        setError("");
        if (next.status === "queued" || next.status === "running" || next.status === "waiting") {
          timer = setTimeout(() => void load(), next.status === "waiting" ? 4_000 : 1_500);
        }
      } catch (cause) {
        if (!closed) setError(getErrorMessage(cause));
      }
    }
    void load();
    return () => { closed = true; clearTimeout(timer); };
  }, [runId, active, revision]);
  return { run: run?.id === runId ? run : undefined, error, refresh: () => setRevision(value => value + 1) };
}
