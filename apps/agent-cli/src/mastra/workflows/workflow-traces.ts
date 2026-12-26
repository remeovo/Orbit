import { randomBytes } from "node:crypto";
import type { TracingOptions } from "@mastra/core/observability";
import type { WorkflowRunSnapshot, WorkflowRunTrace } from "@orbit/workflow-core";

/** 本地观测地址。只由 Runtime 的 Langfuse 配置装配。 */
export type WorkflowTraceLocation = { origin: string; projectId?: string };

const MAX_TRACE_REFERENCES = 32;

/** 给每次原生执行预留独立 Trace ID，并保留初次执行及最近的恢复引用。 */
export function recordWorkflowTrace(snapshot: WorkflowRunSnapshot, langfuse: WorkflowTraceLocation | undefined,
  kind: WorkflowRunTrace["kind"], recoveryId?: string) {
  const metadata = { orbitRunId: snapshot.id, ...(recoveryId ? { orbitRecoveryId: recoveryId } : {}) };
  const tracingOptions: TracingOptions = { hideInput: true, hideOutput: true, metadata };
  if (!langfuse) return { snapshot, tracingOptions };
  const traceId = randomBytes(16).toString("hex");
  const trace: WorkflowRunTrace = { traceId, kind, startedAt: Date.now(),
    ...(recoveryId ? { recoveryId } : {}),
    ...(langfuse.projectId ? { url: `${langfuse.origin}/project/${langfuse.projectId}/traces/${traceId}` } : {}),
  };
  const traces = snapshot.traces ?? [];
  const initial = traces[0]?.kind === "start" ? traces.slice(0, 1) : [];
  const recent = traces.slice(Math.max(initial.length, traces.length - (MAX_TRACE_REFERENCES - initial.length - 1)));
  return { snapshot: { ...snapshot, traces: [...initial, ...recent, trace] }, tracingOptions: { ...tracingOptions, traceId } };
}
