import { expect, it, vi } from "vitest";
import { createWorkbenchFixture } from "../../fixtures/workbench.js";
import { WorkbenchExecution } from "../../../src/workbench/workbench-execution.service.js";

it("停机先传播中止并等待回合终态，再允许关闭共享数据库", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const session = qa.state.create({ modelId: "qa" }); let aborts = 0;
    const stream = vi.spyOn(qa.proxy, "workbenchTurnStream").mockImplementation(async (_body, signal) => {
      let ended = false;
      return new Response(new ReadableStream({ start(controller) { signal.addEventListener("abort", () => { aborts++; if (!ended) { ended = true; controller.close(); } }, { once: true }); }, cancel() { ended = true; } }));
    });
    const executor = new WorkbenchExecution(qa.state, qa.grants, qa.proxy, qa.attachments, qa.registry, qa.operations);
    expect(executor.start(session.id, { turnId: "active", revision: 0, message: "工作" }).turn.status).toBe("running");
    await vi.waitFor(() => expect(stream).toHaveBeenCalledOnce());
    await executor.onModuleDestroy();
    expect(aborts).toBe(1); expect(qa.state.getTurn(session.id, "active").status).toBe("cancelled");
    expect(() => executor.start(session.id, { turnId: "new", revision: qa.state.get(session.id).revision, message: "工作" })).toThrow(/停止/);
    await executor.onModuleDestroy(); expect(aborts).toBe(1);
  } finally { await qa.close(); }
});
it("超出近期窗口的旧请求重放不受当前全局执行名额影响，也不再次调用 Runtime", async () => {
  const qa = await createWorkbenchFixture();
  try {
    const session = qa.state.create({ modelId: "qa" });
    const first = { turnId: "old", revision: 0, message: "原请求" };
    qa.state.begin(session.id, first); qa.state.complete(session.id, "old", { reply: "完成" });
    for (let i = 0; i < 12; i++) { qa.state.begin(session.id, { turnId: `later${i}`, revision: qa.state.get(session.id).revision, message: "之后" }); qa.state.complete(session.id, `later${i}`, { reply: "完成" }); }
    const tokens = Array.from({ length: 4 }, (_, i) => qa.grants.open(`other${i}`, "active").token);
    const stream = vi.spyOn(qa.proxy, "workbenchTurnStream");
    const executor = new WorkbenchExecution(qa.state, qa.grants, qa.proxy, qa.attachments, qa.registry, qa.operations);
    expect(executor.start(session.id, first)).toMatchObject({ replayed: true, turn: { id: "old", status: "succeeded" } });
    expect(stream).not.toHaveBeenCalled(); for (const token of tokens) qa.grants.close(token);
  } finally { await qa.close(); }
});

it.each([
  { artifact: "plan", code: "WORKBENCH_CONTEXT_LIMIT", reply: "配置方案已保存。你可以打开「查看方案」，确认后创建 Agent 草稿。" },
  { artifact: "card", code: "WORKBENCH_CONTEXT_LIMIT", reply: "Agent 卡片已保存。你可以打开卡片检查配置和试跑。" },
  { artifact: "run", code: "WORKBENCH_MODEL_FAILED", reply: "试跑或运行已启动。你可以打开「查看运行结果」查看最新状态。" },
  { artifact: "none", code: "WORKBENCH_CONTEXT_FAILED", reply: "这一步暂时未完成。刚才的消息已保留，你可以在当前会话继续。" },
])("末步回复未完成时按真实成果回复（$artifact），同一请求不会重跑", async ({ artifact, code, reply }) => {
  const qa = await createWorkbenchFixture();
  try {
    const session = qa.state.create({ modelId: "qa" });
    const input = { turnId: "context", revision: 0, message: "配置需求拆解 Agent" };
    const stream = vi.spyOn(qa.proxy, "workbenchTurnStream").mockImplementation(async () => {
      if (artifact !== "none") {
        qa.state.recordOperation({
          id: "op", sessionId: session.id, turnId: input.turnId, tool: artifact === "plan" ? "design_agent" : artifact === "run" ? "test_agent" : "save_agent_design",
          requestFingerprint: "hash", arguments: {}, status: "succeeded", reservedId: "reserved", createdAt: 1, updatedAt: 2,
          result: { plan: { name: "拆解助手" } }, resources: artifact === "card" ? [{ type: "agent", id: "created" }] : artifact === "run" ? [{ type: "run", id: "test-run" }] : [],
        });
      }
      return new Response(JSON.stringify({ type: "error", code, message: "内部上下文错误" }) + "\n");
    });
    const executor = new WorkbenchExecution(qa.state, qa.grants, qa.proxy, qa.attachments, qa.registry);
    executor.start(session.id, input);
    await vi.waitFor(() => expect(qa.state.getTurn(session.id, input.turnId)).toMatchObject({ status: "failed", error: { code }, reply }));
    expect(qa.state.get(session.id).resources).toHaveLength(artifact === "card" || artifact === "run" ? 1 : 0);
    expect(executor.start(session.id, input)).toMatchObject({ replayed: true, turn: { reply } });
    expect(stream).toHaveBeenCalledOnce();
    qa.state.begin(session.id, { turnId: "continue", revision: qa.state.get(session.id).revision, message: "继续刚才的任务" });
    expect(qa.state.context(session.id, "continue").history).toEqual([{ ordinal: 1, message: input.message, reply }]);
  } finally { await qa.close(); }
});
