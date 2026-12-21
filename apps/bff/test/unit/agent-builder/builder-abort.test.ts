import { expect, it } from "vitest";
import { awaitBuilderRead } from "../../../src/agent-builder/builder-abort.js";
it("不响应取消的只读依赖不能卡住本轮，迟到结果被忽略", async () => {
  const controller = new AbortController(); let finish!: (value: string) => void;
  const late = new Promise<string>(resolve => { finish = resolve; });
  const waiting = awaitBuilderRead(late, controller.signal);
  const rejected = expect(waiting).rejects.toThrow("stopped");
  controller.abort(new Error("stopped")); await rejected; finish("late");
  expect(await late).toBe("late");
});
it("立即取消、正常成功、上游错误均保持原语义", async () => {
  const controller = new AbortController(); controller.abort(new Error("cancelled"));
  await expect(awaitBuilderRead(Promise.resolve("x"), controller.signal)).rejects.toThrow("cancelled");
  expect(await awaitBuilderRead(Promise.resolve("x"), new AbortController().signal)).toBe("x");
  await expect(awaitBuilderRead(Promise.reject(new Error("upstream")), new AbortController().signal)).rejects.toThrow("upstream");
});
