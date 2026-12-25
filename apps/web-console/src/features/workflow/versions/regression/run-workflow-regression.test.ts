import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkflowDraft, WorkflowRunSnapshot } from "@orbit/workflow-core";
import { cancelWorkflowRun, fetchWorkflowRun, startWorkflowRun } from "../../../../api/workflows";
import { ApiRequestError } from "../../../../api/client";
import { runWorkflowRegression } from "./run-workflow-regression";

vi.mock("../../../../api/workflows");
const draft: WorkflowDraft = { id: "sales", schemaVersion: 2, name: "Sales", summary: "", revision: 3, createdAt: 1, updatedAt: 1, nodes: [], edges: [] };
const test = { name: "合计", inputs: { amount: 25 }, expected: { total: 25 } };
const pending: WorkflowRunSnapshot = { id: "run-v1", workflowId: draft.id, status: "queued", mode: "production", inputs: test.inputs, createdAt: 1, nodeRuns: {} };
const passed: WorkflowRunSnapshot = { ...pending, status: "succeeded", output: test.expected };

beforeEach(() => vi.resetAllMocks());
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it("waits for the pinned baseline and reports approvals without submitting a decision", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const onRun = vi.fn();
  vi.mocked(startWorkflowRun).mockResolvedValueOnce(pending).mockResolvedValueOnce({ ...passed, id: "run-draft", mode: "draft", status: "waiting" });
  vi.mocked(fetchWorkflowRun).mockResolvedValueOnce(passed);
  const batch = runWorkflowRegression({ cases: [test], draft, versionId: "v1", signal: controller.signal, onRun });
  await vi.advanceTimersByTimeAsync(0);
  expect(startWorkflowRun).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(600);
  await batch;
  expect(startWorkflowRun).toHaveBeenNthCalledWith(1, { workflowId: draft.id, versionId: "v1", mode: "production", inputs: test.inputs });
  expect(startWorkflowRun).toHaveBeenNthCalledWith(2, { workflowId: draft.id, draft, mode: "draft", inputs: test.inputs });
  expect(onRun).toHaveBeenCalledWith(test.name, "draft", expect.objectContaining({ status: "waiting" }));
  expect(cancelWorkflowRun).not.toHaveBeenCalled();
});

it("keeps the startup receipt when stopped in flight and cancels without launching the draft", async () => {
  const controller = new AbortController();
  let accept!: (run: WorkflowRunSnapshot) => void;
  vi.mocked(startWorkflowRun).mockImplementationOnce(() => new Promise(resolve => { accept = resolve; }));
  vi.mocked(cancelWorkflowRun).mockResolvedValueOnce({ ...pending, status: "cancelled" });
  const onRun = vi.fn();
  const batch = runWorkflowRegression({ cases: [test], draft, versionId: "v1", signal: controller.signal, onRun });
  controller.abort();
  accept(pending);
  await batch;
  expect(cancelWorkflowRun).toHaveBeenCalledTimes(1);
  expect(cancelWorkflowRun).toHaveBeenCalledWith(pending.id);
  expect(startWorkflowRun).toHaveBeenCalledTimes(1);
  expect(onRun).toHaveBeenLastCalledWith(test.name, "baseline", expect.objectContaining({ status: "cancelled" }));
});

it("records input rejection but stops the batch on a service failure", async () => {
  const controller = new AbortController();
  const onRun = vi.fn();
  vi.mocked(startWorkflowRun).mockRejectedValueOnce(new ApiRequestError("缺少必填输入", 400, "WORKFLOW_RUN_INVALID", {}))
    .mockRejectedValueOnce(new ApiRequestError("服务不可用", 503, "WORKFLOW_RUNTIME_DRAINING", {}));
  await expect(runWorkflowRegression({ cases: [test, { ...test, name: "第二条" }], draft, versionId: "v1", signal: controller.signal, onRun })).rejects.toMatchObject({ status: 503 });
  expect(onRun).toHaveBeenCalledTimes(1);
  expect(onRun).toHaveBeenCalledWith(test.name, "baseline", expect.objectContaining({ status: "rejected" }));
  expect(startWorkflowRun).toHaveBeenCalledTimes(2);
});

it("keeps comparing after a workflow has run for more than a minute", async () => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation(milliseconds => {
    const deadline = new AbortController();
    setTimeout(() => deadline.abort(), milliseconds);
    return deadline.signal;
  });
  const onRun = vi.fn();
  const finishesAt = Date.now() + 125_000;
  vi.mocked(startWorkflowRun).mockResolvedValueOnce(pending).mockResolvedValueOnce({ ...passed, mode: "draft", id: "run-draft" });
  vi.mocked(fetchWorkflowRun).mockImplementation(async () => Date.now() >= finishesAt ? passed : { ...pending, status: "running" });
  vi.mocked(cancelWorkflowRun).mockResolvedValue({ ...pending, status: "cancelled" });
  const batch = runWorkflowRegression({ cases: [test], draft, versionId: "v1", signal: new AbortController().signal, onRun });
  const completion = batch.catch(error => error);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(startWorkflowRun).toHaveBeenCalledTimes(1);
  expect(onRun).toHaveBeenLastCalledWith(test.name, "baseline", expect.objectContaining({ status: "running" }));
  await vi.advanceTimersByTimeAsync(66_000);
  expect(await completion).toBeUndefined();
  expect(onRun).toHaveBeenCalledWith(test.name, "baseline", expect.objectContaining({ status: "succeeded" }));
  expect(onRun).toHaveBeenLastCalledWith(test.name, "draft", expect.objectContaining({ status: "succeeded" }));
  expect(cancelWorkflowRun).not.toHaveBeenCalled();
});

it("shows the actual terminal result if completion races with stop", async () => {
  const controller = new AbortController();
  const onRun = vi.fn();
  vi.mocked(startWorkflowRun).mockResolvedValueOnce(pending);
  vi.mocked(cancelWorkflowRun).mockRejectedValueOnce(new ApiRequestError("运行已经完成", 409, "WORKFLOW_RUN_TERMINAL", {}));
  vi.mocked(fetchWorkflowRun).mockResolvedValueOnce(passed);
  const batch = runWorkflowRegression({ cases: [test], draft, versionId: "v1", signal: controller.signal, onRun });
  controller.abort();
  await batch;
  expect(startWorkflowRun).toHaveBeenCalledTimes(1);
  expect(onRun).toHaveBeenLastCalledWith(test.name, "baseline", expect.objectContaining({ status: "succeeded" }));
});
