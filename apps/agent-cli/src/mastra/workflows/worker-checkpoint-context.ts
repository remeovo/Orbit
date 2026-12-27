import { AsyncLocalStorage } from "node:async_hooks";
import type { WorkflowWorkerArchiveDispatch, WorkflowWorkerCheckpoint } from "@orbit/runtime-contracts";

/** 仅由租约 Worker 在进程内注入，回调和租约凭据不进入 Mastra 的持久化状态。 */
export const workflowWorkerCheckpoints = new AsyncLocalStorage<{
  attemptId: string;
  results: Map<string, Record<string, unknown>>;
  archive?: {
    toolId: string;
    signal: AbortSignal;
    begin(intent: { nodeId: string; binding: string; inputHash: string }, signal: AbortSignal): Promise<WorkflowWorkerArchiveDispatch>;
    confirm(result: unknown, signal: AbortSignal): Promise<void>;
  };
  save(checkpoint: WorkflowWorkerCheckpoint, signal: AbortSignal): Promise<void>;
}>();
