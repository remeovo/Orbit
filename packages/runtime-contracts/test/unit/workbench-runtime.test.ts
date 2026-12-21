import { expect, it } from "vitest";
import { readWorkbenchRuntimeEvents } from "../../src/workbench-runtime.js";
function stream(text: string, size = 3) { return new ReadableStream<Uint8Array>({ start(controller) { const bytes = new TextEncoder().encode(text); for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size)); controller.close(); } }); }
it("运行事件支持 UTF-8 跨分片，不接受畸形状态或超大事件", async () => {
  const result = [];
  for await (const event of readWorkbenchRuntimeEvents(stream('{"type":"text","delta":"中文"}\n'), new AbortController().signal)) result.push(event);
  expect(result).toEqual([{ type: "text", delta: "中文" }]);
  for (const input of ['{"type":"operation.updated","status":"succeeded"}\n', '{"type":"progress","progress":{}}\n', '{"type":"text","delta":1}\n', "x".repeat(256001)]) {
    await expect((async () => { for await (const _event of readWorkbenchRuntimeEvents(stream(input, 1024), new AbortController().signal)) { /* 必须拒绝。 */ } })()).rejects.toThrow();
  }
});
it("取消阻断未完成流并释放 reader，不等待模型继续返回", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
  const controller = new AbortController();
  const iterator = readWorkbenchRuntimeEvents(body, controller.signal), next = iterator.next();
  controller.abort(); await expect(next).rejects.toThrow(); expect(cancelled).toBe(true); expect(body.locked).toBe(false);
});
