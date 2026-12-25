import type { WorkflowRunCenterFilter, WorkflowRunCenterPage } from "@orbit/runtime-contracts";
import { useEffect, useState } from "react";
import { fetchWorkflowRunCenter } from "../../../api/workflow-run-center";
import { getErrorMessage } from "../../../lib/errors/error-factory";

/** 当前页每次只发出一个查询。离开运行中心会释放定时器和请求。 */
export function useWorkflowRunCenter(active: boolean, filter: WorkflowRunCenterFilter, cursor: string | undefined, revision: number) {
  const { status, mode, workflowId } = filter;
  const key = JSON.stringify([status, mode, workflowId, cursor]);
  const [result, setResult] = useState<{ key: string; data: WorkflowRunCenterPage; at: number }>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load(initial: boolean) {
      if (initial) setLoading(true);
      try {
        const data = await fetchWorkflowRunCenter({ status, mode, workflowId }, cursor, controller.signal);
        if (controller.signal.aborted) return;
        setResult({ key, data, at: Date.now() });
        setError("");
      } catch (error) {
        if (!controller.signal.aborted) setError(getErrorMessage(error));
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          // 历史页保留浏览位置，由用户主动刷新。
          if (!cursor) timer = setTimeout(() => void load(false), 5_000);
        }
      }
    }
    setError("");
    void load(true);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, status, mode, workflowId, cursor, key, revision]);

  return { result: result?.key === key ? result : undefined, loading, error };
}
