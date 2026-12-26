import { beforeEach, expect, it, vi } from "vitest";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { fetchWorkflowRun } from "../../api/index";
import { createAppError } from "../../lib/errors/error-factory";
import { useWorkbenchRun } from "./use-workbench-run";

const hooks = vi.hoisted(() => ({
  cursor: 0, values: [] as unknown[],
  epoch: undefined as { current: number } | undefined,
  effect: undefined as (() => void | (() => void)) | undefined,
}));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useEffect: (effect: typeof hooks.effect) => { hooks.effect = effect; },
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [hooks.values[index], (value: unknown) => { hooks.values[index] = value; }];
  },
  useRef: (initial: number) => hooks.epoch ??= { current: initial },
}));
vi.mock("../../api/index", () => ({ fetchWorkflowRun: vi.fn() }));

beforeEach(() => {
  hooks.cursor = 0;
  hooks.values = [];
  hooks.epoch = undefined;
  hooks.effect = undefined;
  vi.mocked(fetchWorkflowRun).mockReset();
});

it("审批或取消返回结果后，较早的查询不能把运行变回等待审批", async () => {
  const waiting: WorkflowRunSnapshot = {
    id: "run-a", workflowId: "flow-a", mode: "draft", status: "waiting", createdAt: 1, inputs: {}, nodeRuns: {},
  };
  let deliverOld!: (snapshot: WorkflowRunSnapshot) => void;
  const older = new Promise<WorkflowRunSnapshot>(resolve => { deliverOld = resolve; });
  vi.mocked(fetchWorkflowRun).mockReturnValueOnce(older);
  const first = useWorkbenchRun(waiting.id, true);
  const cleanup = hooks.effect?.();
  try {
    first.applySnapshot({ ...waiting, status: "cancelled" });
    deliverOld(waiting);
    await older;
    hooks.cursor = 0;
    expect(useWorkbenchRun(waiting.id, true).run?.status).toBe("cancelled");
  } finally {
    if (typeof cleanup === "function") cleanup();
  }
});


it.each([403, 404, 503])("读取状态返回 %i 时，关闭详情会停止读取，权限或缺失不自动请求", async (status) => {
  vi.useFakeTimers();
  let cleanup: void | (() => void) = undefined;
  try {
    vi.mocked(fetchWorkflowRun).mockRejectedValue(createAppError("", { status }));
    const { refresh } = useWorkbenchRun("run-a", true);
    cleanup = hooks.effect?.();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchWorkflowRun).toHaveBeenCalledTimes(status === 503 ? 2 : 1);
    const signal = vi.mocked(fetchWorkflowRun).mock.calls.at(-1)![1];
    if (typeof cleanup === "function") cleanup();
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchWorkflowRun).toHaveBeenCalledTimes(status === 503 ? 2 : 1);
    // 手工重试重开轮询代次，旧状态查询不能继续。
    refresh();
    hooks.cursor = 0;
    useWorkbenchRun("run-a", true);
    cleanup = hooks.effect?.();
    expect(fetchWorkflowRun).toHaveBeenCalledTimes(status === 503 ? 3 : 2);
  } finally {
    if (typeof cleanup === "function") cleanup();
    vi.useRealTimers();
  }
});
