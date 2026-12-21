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
