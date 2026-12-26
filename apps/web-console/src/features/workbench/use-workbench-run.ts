import { useEffect, useRef, useState } from "react";
import { fetchWorkflowRun } from "../../api/index";
import { createAppError } from "../../lib/errors/error-factory";

export const workbenchRunStatuses = {
  queued: "排队中", running: "运行中", waiting: "等待审批", succeeded: "已完成", failed: "失败", cancelled: "已取消",
};

/** 读取活动运行，临时断连时恢复查询。审批或取消的新快照会使旧查询失效。 */
export function useWorkbenchRun(runId: string, active: boolean) {
  const [run, setRun] = useState<Awaited<ReturnType<typeof fetchWorkflowRun>>>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const latestRevision = useRef(0);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 2_000;
    const isCurrent = () => !controller.signal.aborted && revision === latestRevision.current;
    async function load() {
      if (!isCurrent()) return;
      try {
        const next = await fetchWorkflowRun(runId, controller.signal);
        if (!isCurrent()) return;
        setRun(next);
        setError("");
        retryDelay = 2_000;
        if (next.status === "queued" || next.status === "running" || next.status === "waiting") {
          timer = setTimeout(() => void load(), next.status === "waiting" ? 4_000 : 1_500);
        }
      } catch (cause) {
        if (!isCurrent()) return;
        const failure = createAppError(cause);
        setError(failure.message);
        // 只重试状态查询。权限、找不到记录和无效响应需要明确处理。
        if (["network", "timeout", "unavailable", "server", "rate-limit"].includes(failure.kind)) {
          timer = setTimeout(() => void load(), retryDelay);
          retryDelay = Math.min(retryDelay * 2, 16_000);
        }
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [runId, active, revision]);
  function refresh() { setRevision(++latestRevision.current); }
  function applySnapshot(snapshot: Awaited<ReturnType<typeof fetchWorkflowRun>>) {
    if (snapshot.id !== runId) return;
    setRun(snapshot);
    setError("");
    refresh();
  }
  return { run: run?.id === runId ? run : undefined, error, refresh, applySnapshot };
}
