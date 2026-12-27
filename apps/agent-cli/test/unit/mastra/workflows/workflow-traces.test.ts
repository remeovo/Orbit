import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { expect, it } from "vitest";
import { recordWorkflowTrace } from "../../../../src/mastra/workflows/workflow-traces.js";

const run: WorkflowRunSnapshot = { id: "workflow-run", workflowId: "review", mode: "draft", status: "running",
  createdAt: 1, inputs: {}, nodeRuns: {} };

it("禁用观测时沿用原快照，启用后在原运行生成独立的 Trace ID", () => {
  expect(recordWorkflowTrace(run, undefined, "start")).toMatchObject({ snapshot: run,
    tracingOptions: { hideInput: true, hideOutput: true, metadata: { orbitRunId: run.id } } });
  const location = { origin: "http://localhost:3300", projectId: "project" };
  const start = recordWorkflowTrace(run, location, "start");
  const resume = recordWorkflowTrace(start.snapshot, location, "recovery", "recovery-id");
  expect(resume.tracingOptions.traceId).not.toBe(start.tracingOptions.traceId);
  expect(resume.tracingOptions.metadata).toEqual({ orbitRunId: run.id, orbitRecoveryId: "recovery-id" });
  expect(resume.snapshot.traces).toMatchObject([
    { kind: "start", traceId: start.tracingOptions.traceId },
    { kind: "recovery", traceId: resume.tracingOptions.traceId, url: `http://localhost:3300/project/project/traces/${resume.tracingOptions.traceId}` },
  ]);
});

it("按上限保留初次执行和最近的恢复，缺少项目 ID 时只记录引用", () => {
  const location = { origin: "http://localhost:3300" };
  const initial = recordWorkflowTrace(run, location, "start").snapshot;
  let snapshot = initial;
  for (let step = 1; step <= 35; step++) snapshot = recordWorkflowTrace(snapshot, location, "recovery", `recovery-${step}`).snapshot;
  expect(snapshot.traces).toHaveLength(32);
  expect(snapshot.traces?.[0]).toEqual(initial.traces?.[0]);
  expect(snapshot.traces?.[0]?.url).toBeUndefined();
  expect(snapshot.traces?.slice(1).map(trace => trace.recoveryId)).toEqual(Array.from({ length: 31 }, (_item, index) => `recovery-${index + 5}`));
});
