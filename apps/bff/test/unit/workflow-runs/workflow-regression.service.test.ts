import type { BrowserWorkflowRun } from "@orbit/runtime-contracts";
import type { WorkflowRegressionEvent } from "@orbit/workflow-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrganizationOperationsService } from "../../../src/identity/organization-operations.service.js";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
import { SqliteWorkflowsRepository } from "../../../src/workflows/sqlite-workflows.repository.js";
import { WorkflowRegressionRepository } from "../../../src/workflows/workflow-regression.repository.js";
import { WorkflowsService } from "../../../src/workflows/workflows.service.js";
import { WorkflowRunControlError } from "../../../src/workflow-runs/workflow-runs.errors.js";
import { WorkflowRegressionService } from "../../../src/workflow-runs/workflow-regression.service.js";
import { createTestDraft } from "../workflows/test-fixtures.js";

vi.mock("node:timers/promises", async importOriginal => {
  const timers = await importOriginal<typeof import("node:timers/promises")>();
  const setTimeout: typeof timers.setTimeout = (milliseconds, value, options) => vi.isFakeTimers()
    ? new Promise(resolve => globalThis.setTimeout(() => resolve(value), milliseconds))
    : timers.setTimeout(milliseconds, value, options);
  return { ...timers, setTimeout };
});

const draft = createTestDraft();
const testCase = { name: "合计", inputs: { amount: 25 }, expected: { total: 25 } };
const text = JSON.stringify([testCase]);
const pending: BrowserWorkflowRun = {
  id: "run-v1", workflowId: draft.id, status: "queued", mode: "production",
  inputs: testCase.inputs, createdAt: 1, nodeRuns: {}, initiatedBy: null,
};
const passed: BrowserWorkflowRun = { ...pending, status: "succeeded", output: testCase.expected };
let storage: WorkflowDatabase;

function setup() {
  storage = new WorkflowDatabase({ workflowDatabasePath: ":memory:" });
  const workflows = new WorkflowsService(new SqliteWorkflowsRepository(storage), storage, new OrganizationOperationsService(storage));
  workflows.createDraft(draft);
  const repository = new WorkflowRegressionRepository(storage);
  const runs = { start: vi.fn(), get: vi.fn(), cancel: vi.fn() };
  const regression = new WorkflowRegressionService(workflows, repository, runs, storage);
  const emit = vi.fn(async (_event: WorkflowRegressionEvent) => true);
  return { workflows, repository, regression, runs, emit };
}

afterEach(() => { storage.onModuleDestroy(); vi.useRealTimers(); });

describe("发布前回归", () => {
  it("首次发布可只验草稿，并保留发布时采纳的服务端判定", async () => {
    const { workflows, regression, runs, emit } = setup();
    regression.save(draft.id, { expectedRevision: 0, text });
    await expect(workflows.publish(draft.id, { expectedRevision: 0 })).rejects.toMatchObject({ code: "WORKFLOW_REGRESSION_REQUIRED" });
    runs.start.mockResolvedValue({ ...passed, mode: "draft" });
    await regression.run(draft.id, { expectedRevision: 0, suiteId: regression.get(draft.id)?.suiteId }, new AbortController().signal, emit);
    expect(runs.start.mock.calls).toEqual([[{ workflowId: draft.id, mode: "draft", expectedRevision: 0, inputs: testCase.inputs }]]);
    const version = await workflows.publish(draft.id, { expectedRevision: 0 });
    expect(workflows.getVersion(draft.id, version.id).regression).toMatchObject({ caseCount: 1, revision: 0, status: "passed" });
    const nextText = JSON.stringify([{ ...testCase, expected: { total: 99 } }]);
    regression.save(draft.id, { expectedRevision: 0, text: nextText });
    await expect(workflows.publish(draft.id, { expectedRevision: 0 })).rejects.toMatchObject({ code: "WORKFLOW_REGRESSION_REQUIRED" });
    expect(workflows.getVersion(draft.id, version.id).regression).toEqual(version.regression);
  });

  it("支持一分钟以上的真实运行轮询，并从 BFF 启动所选基准和已保存草稿", async () => {
    const { workflows, regression, runs, emit } = setup();
    const baseline = await workflows.publish(draft.id, { expectedRevision: 0 });
    vi.useFakeTimers();
    regression.save(draft.id, { expectedRevision: 0, text, baselineVersionId: baseline.id });
    const finishesAt = Date.now() + 125_000;
    runs.start.mockResolvedValueOnce(pending).mockResolvedValueOnce({ ...passed, id: "run-draft", mode: "draft" });
    runs.get.mockImplementation(async () => Date.now() >= finishesAt ? passed : { ...pending, status: "running" });
    const batch = regression.run(draft.id, { expectedRevision: 0, suiteId: regression.get(draft.id)?.suiteId }, new AbortController().signal, emit);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runs.start).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ type: "run", run: expect.objectContaining({ status: "running" }) }));
    await vi.advanceTimersByTimeAsync(66_000);
    await batch;
    expect(runs.start.mock.calls).toEqual([
      [{ workflowId: draft.id, mode: "production", versionId: baseline.id, inputs: testCase.inputs }],
      [{ workflowId: draft.id, mode: "draft", expectedRevision: 0, inputs: testCase.inputs }],
    ]);
    expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ type: "result", result: expect.objectContaining({ status: "passed" }) }));
  });

  it("停止在途启动且等到取消完成，拒绝并发启动和过期停止令牌", async () => {
    const { workflows, regression, runs, emit } = setup();
    await workflows.publish(draft.id, { expectedRevision: 0 });
    regression.save(draft.id, { expectedRevision: 0, text });
    const started = Promise.withResolvers<BrowserWorkflowRun>();
    runs.start.mockReturnValueOnce(started.promise);
    runs.cancel.mockResolvedValueOnce({ ...pending, status: "cancelled" });
    const batch = regression.run(draft.id, { expectedRevision: 0, suiteId: regression.get(draft.id)?.suiteId }, new AbortController().signal, emit);
    await expect(regression.run(draft.id, { expectedRevision: 0, suiteId: regression.get(draft.id)?.suiteId }, new AbortController().signal, emit)).rejects.toMatchObject({ code: "WORKFLOW_REGRESSION_BUSY" });
    await vi.waitFor(() => expect(runs.start).toHaveBeenCalledTimes(1));
    regression.stop(draft.id, "old-attempt");
    const [event] = emit.mock.calls[0]!;
    if (event.type !== "started") throw new Error("没有收到启动确认");
    regression.stop(draft.id, event.attemptId);
    started.resolve(pending);
    await batch;
    expect(runs.start).toHaveBeenCalledTimes(1);
    expect(runs.cancel.mock.calls).toEqual([[pending.id]]);
    expect(emit).toHaveBeenLastCalledWith({ type: "stopped" });
    await expect(workflows.publish(draft.id, { expectedRevision: 0 })).rejects.toMatchObject({ code: "WORKFLOW_REGRESSION_REQUIRED" });
  });

  it.each(["revision", "suite"] as const)("执行过程中修改 %s 时不接受旧批次的结果", async changed => {
    const { workflows, regression, runs, emit, repository } = setup();
    regression.save(draft.id, { expectedRevision: 0, text });
    const started = Promise.withResolvers<BrowserWorkflowRun>();
    runs.start.mockReturnValueOnce(started.promise);
    const batch = regression.run(draft.id, { expectedRevision: 0, suiteId: regression.get(draft.id)?.suiteId }, new AbortController().signal, emit);
    await vi.waitFor(() => expect(runs.start).toHaveBeenCalledTimes(1));
    if (changed === "revision") workflows.saveDraft(draft.id, { expectedRevision: 0, draft: { ...draft, name: "新版" } });
    else regression.save(draft.id, { expectedRevision: 0, text: JSON.stringify([{ ...testCase, name: "新用例" }]) });
    started.resolve(passed);
    await expect(batch).rejects.toMatchObject({ code: "WORKFLOW_REGRESSION_STALE" });
    expect(repository.get(draft.id)?.result).toBeUndefined();
    await expect(workflows.publish(draft.id, { expectedRevision: changed === "revision" ? 1 : 0 })).rejects.toMatchObject({ code: "WORKFLOW_REGRESSION_REQUIRED" });
  });

  it("拒绝以已被其他标签页更换的用例启动回归", async () => {
    const { regression, runs, emit } = setup();
    const original = regression.save(draft.id, { expectedRevision: 0, text });
    regression.save(draft.id, { expectedRevision: 0, text: JSON.stringify([{ ...testCase, name: "新用例" }]) });
    await expect(regression.run(draft.id, { expectedRevision: 0, suiteId: original?.suiteId }, new AbortController().signal, emit))
      .rejects.toMatchObject({ code: "WORKFLOW_REGRESSION_STALE" });
    expect(runs.start).not.toHaveBeenCalled();
  });

  it("辨别可断言的输入拒绝和需要复跑的服务故障", async () => {
    const { workflows, regression, runs, emit, repository } = setup();
    await workflows.publish(draft.id, { expectedRevision: 0 });
    const errorText = JSON.stringify([{ name: "缺金额", inputs: {}, expectedError: "WORKFLOW_RUN_INPUT_INVALID" }]);
    regression.save(draft.id, { expectedRevision: 0, text: errorText });
    runs.start.mockRejectedValue(new WorkflowRunControlError(400, "WORKFLOW_RUN_INPUT_INVALID", "缺少金额"));
    await regression.run(draft.id, { expectedRevision: 0, suiteId: regression.get(draft.id)?.suiteId }, new AbortController().signal, emit);
    expect(repository.get(draft.id)?.result?.status).toBe("passed");
    runs.start.mockRejectedValue(new WorkflowRunControlError(503, "WORKFLOW_RUNTIME_DRAINING", "服务不可用"));
    await expect(regression.run(draft.id, { expectedRevision: 0, suiteId: regression.get(draft.id)?.suiteId }, new AbortController().signal, emit)).rejects.toMatchObject({ statusCode: 503 });
    expect(repository.get(draft.id)?.result).toBeUndefined();
  });
});
