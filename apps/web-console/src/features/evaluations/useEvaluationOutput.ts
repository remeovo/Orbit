import { useEffect, useState } from "react";
import type { EvaluationResult, EvaluationTarget } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { createWorkflowRunEventStream, fetchWorkflowRun } from "../../api/workflows";
import { getErrorMessage } from "../../lib/errors/error-factory";

const previewLimit = 32_000;

type Output = { json?: Record<string, unknown>; raw?: string; truncated?: boolean; message?: string; error?: string; loading?: boolean };

/** 已有输出直接读运行快照。格式失败时按最后一次 Agent 尝试回放文本。 */
export function useEvaluationOutput(result: EvaluationResult | undefined, kind: EvaluationTarget["kind"] = "agent") {
  const id = result?.runId;
  const status = result?.runStatus;
  const [loaded, setLoaded] = useState<{ id: string; status: string; output: Output }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!id || !status || (status !== "succeeded" && status !== "failed")) return;
    const controller = new AbortController();
    const save = (output: Output) => {
      if (!controller.signal.aborted) setLoaded({ id, status, output });
    };
    let close: (() => void) | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    function replay(run: WorkflowRunSnapshot, nodeId: string, message: string) {
      let raw = "";
      let truncated = false;
      function finish(error?: string) {
        close?.();
        clearTimeout(timeout);
        save({ raw: raw || undefined, truncated, message, error });
      }
      const stream = createWorkflowRunEventStream({ runId: run.id, onEvent(event) {
        if ("nodeId" in event && event.nodeId === nodeId) {
          if (event.type === "node.status" && event.status === "running") { raw = ""; truncated = false; }
          if (event.type === "node.output" && event.delta) {
            raw += event.delta.slice(0, previewLimit - raw.length);
            if (raw.length >= previewLimit) truncated = true;
          }
        }
      }, onTerminal: () => finish(), onError: () => finish("暂时无法读取模型原文。") });
      close = stream.close;
      timeout = setTimeout(() => finish("读取模型原文超时。"), 8_000);
    }
    void fetchWorkflowRun(id, controller.signal).then(run => {
      if (controller.signal.aborted) return;
      const json = kind === "workflow" ? run.output : run.output?.result;
      if (json && typeof json === "object" && !Array.isArray(json)) {
        save({ json: json as Record<string, unknown> });
        return;
      }
      const failed = Object.values(run.nodeRuns).find(node => node.error?.code === "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID");
      if (failed && kind !== "workflow") replay(run, failed.nodeId, "输出契约不符，未生成可用的结果 JSON。");
      else save({ message: run.error?.message });
    }).catch(error => save({ error: getErrorMessage(error) }));
    return () => { controller.abort(); close?.(); clearTimeout(timeout); };
  }, [id, status, kind, retry]);
  const output: Output = loaded && loaded.id === id && loaded.status === status ? loaded.output
    : { loading: status === "succeeded" || status === "failed" };
  return { ...output, onRetry: () => { setLoaded(undefined); setRetry(value => value + 1); } };
}
