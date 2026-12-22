import { isTerminalWorkflowRunStatus, type WorkflowDraft, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { cancelWorkflowRun, fetchWorkflowRun, startWorkflowRun } from "../../../../api/workflows";
import { ApiRequestError } from "../../../../api/client";
import { getErrorMessage, UserInputError } from "../../../../lib/errors/error-factory";
import type { RegressionCase, RegressionRun } from "./workflow-regression";

export type RegressionSide = "baseline" | "draft";

function delay(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, 600);
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** 顺序执行同一用例的基准版本和草稿，使用已捕获的草稿快照和真实 Runtime 结果。 */
export async function runWorkflowRegression({ cases, draft, versionId, signal, onRun }: {
  cases: RegressionCase[]; draft: WorkflowDraft; versionId: string; signal: AbortSignal;
  onRun: (name: string, side: RegressionSide, run: RegressionRun) => void;
}): Promise<void> {
  for (const test of cases) for (const side of ["baseline", "draft"] as const) {
    if (signal.aborted) return;
    let snapshot: WorkflowRunSnapshot | undefined;
    const deadline = AbortSignal.timeout(60_000);
    const pollSignal = AbortSignal.any([signal, deadline]);
    const report = ({ id, status, output, error }: WorkflowRunSnapshot) => onRun(test.name, side, { id, status, output, error });
    try {
      // 等启动回执返回后才取消，避免丢失已经启动的 run ID。
      snapshot = await startWorkflowRun(side === "baseline"
        ? { workflowId: draft.id, mode: "production", versionId, inputs: test.inputs }
        : { workflowId: draft.id, mode: "draft", draft, inputs: test.inputs });
      report(snapshot);
      while (!isTerminalWorkflowRunStatus(snapshot.status) && snapshot.status !== "waiting") {
        await delay(pollSignal);
        snapshot = await fetchWorkflowRun(snapshot.id, pollSignal);
      }
      if (signal.aborted) throw signal.reason;
      report(snapshot);
    } catch (error) {
      if (!snapshot && !signal.aborted && !deadline.aborted && error instanceof ApiRequestError && [400, 422].includes(error.status)) {
        onRun(test.name, side, { status: "rejected", error: { code: error.code, message: error.message } });
        continue;
      }
      if (!snapshot) throw error;
      if (!isTerminalWorkflowRunStatus(snapshot.status)) {
        try { report(await cancelWorkflowRun(snapshot.id)); }
        catch (cancelError) {
          if (!(cancelError instanceof ApiRequestError) || cancelError.code !== "WORKFLOW_RUN_TERMINAL") {
            throw new UserInputError(`无法取消运行 ${snapshot.id}。${getErrorMessage(cancelError)}`);
          }
          report(await fetchWorkflowRun(snapshot.id));
        }
      }
      if (!signal.aborted && !deadline.aborted) throw error;
      if (deadline.aborted && !signal.aborted) throw new UserInputError(`用例「${test.name}」超过 60 秒，批次已停止。`);
      return;
    }
  }
}
