import { beforeEach, expect, it, vi } from "vitest";
import type { AgentBuilderSession } from "@orbit/runtime-contracts";
import { AgentBuilderWorkflowPlan } from "./AgentBuilderWorkflowPlan";
import { agentBuilderApi as api } from "../../api/agent-builder";

const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0, refs: [] as Array<{ current: unknown }>, refCursor: 0, effects: [] as Array<() => void | (() => void)> }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useState: (initial: unknown) => { const index = hooks.cursor++; if (!(index in hooks.values)) hooks.values[index] = initial; return [hooks.values[index], (value: unknown) => { hooks.values[index] = value; }]; },
  useRef: (initial: unknown) => hooks.refs[hooks.refCursor++] ??= { current: initial },
  useEffect: (effect: () => void | (() => void)) => { hooks.effects.push(effect); },
}));
vi.mock("../../api/agent-builder", () => ({ agentBuilderApi: { workflowStatus: vi.fn() } }));
const session: AgentBuilderSession = { id: "first", mode: "workflow", title: "设计", revision: 1, modelId: "qa", agentId: "reserved", plan: { name: "", description: "", systemPrompt: "", preferences: "", modelId: "qa", skillIds: [] }, messages: [], operations: [], createdAt: 0, updatedAt: 0,
  workflowDesign: { roles: [{ id: "translator", purpose: "翻译", agentVersionId: "v1" }], openQuestions: [], draft: { id: "design", schemaVersion: 2, name: "设计", summary: "", revision: 0, createdAt: 0, updatedAt: 0, nodes: [], edges: [] } } };
function render(value: AgentBuilderSession) {
  hooks.cursor = 0; hooks.refCursor = 0; hooks.effects = [];
  AgentBuilderWorkflowPlan({ session: value, busy: false, onReload: async () => {} });
  return hooks.effects.at(-1)!();
}
function deferred() {
  let resolve!: (value: Awaited<ReturnType<typeof api.workflowStatus>>) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Awaited<ReturnType<typeof api.workflowStatus>>>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
beforeEach(() => { hooks.values = []; hooks.refs = []; vi.resetAllMocks(); });
it.each(["会话", "修订"])("切换%s后，旧请求的成功结果不能把新设计标记为通过", async kind => {
  const old = deferred(), current = deferred();
  vi.mocked(api.workflowStatus).mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  const cleanup = render(session); if (typeof cleanup === "function") cleanup();
  render(kind === "会话" ? { ...session, id: "second" } : { ...session, revision: 2 });
  const result = { roles: [{ roleId: "translator", status: "draft" }] };
  current.resolve(result); await Promise.resolve();
  old.resolve({ roles: [{ roleId: "translator", status: "succeeded" }] }); await Promise.resolve();
  expect(hooks.values[0]).toEqual(result);
});
it("旧设计的延迟错误不能覆盖当前设计的验证结果", async () => {
  const old = deferred(), current = deferred();
  vi.mocked(api.workflowStatus).mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  const cleanup = render(session); if (typeof cleanup === "function") cleanup(); render({ ...session, revision: 2 });
  current.resolve({ roles: [{ roleId: "translator", status: "reused" }] }); await Promise.resolve();
  old.reject(new Error("旧请求失败")); await Promise.resolve();
  expect(hooks.values[1]).toBe("");
});
