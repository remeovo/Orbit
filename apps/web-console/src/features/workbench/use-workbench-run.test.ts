import { expect, it, vi } from "vitest";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { fetchWorkflowRun } from "../../api/index";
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
