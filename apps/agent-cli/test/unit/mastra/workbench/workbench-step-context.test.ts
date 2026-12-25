import { expect, it } from "vitest";
import { fitWorkbenchStep } from "../../../../src/mastra/workbench/workbench-step-context.js";

it("上下文不足时先压缩运行回执，并保留附件正文和分段位置", () => {
  type Messages = Parameters<typeof fitWorkbenchStep>[0];
  const result = (toolName: string, detail: Record<string, unknown>) => ({
    type: "tool-invocation" as const,
    toolInvocation: { state: "result" as const, toolCallId: toolName, toolName, args: {}, result: {
      status: "succeeded", operationId: toolName, resources: [], result: detail,
    } },
  });
  const attachment = result("read_message_file", { part: 1, nextPart: 2, text: `ORBIT-HEAD ${"附件正文。".repeat(1000)}` });
  const run = result("get_run", { run: { id: "run-1", status: "succeeded", output: "运行详情。".repeat(1000) } });
  const messages: Messages = [{ id: "assistant", role: "assistant", createdAt: new Date(), content: { format: 2, parts: [attachment, run] } }];
  const estimate = (candidate: Messages) => JSON.stringify(candidate).length;
  const available = estimate(messages) - 2000;

  const fitted = fitWorkbenchStep(messages, available, estimate);
  expect(fitted.cost).toBeLessThanOrEqual(available);
  expect(fitted.messages[0]?.content.parts[0]).toEqual(attachment);
  expect(fitted.messages[0]?.content.parts[1]).toMatchObject({ toolInvocation: { result: { contextCompacted: true, result: { run: { id: "run-1" } } } } });

  const tooLarge = fitWorkbenchStep(messages, 1000, estimate);
  expect(tooLarge.cost).toBeGreaterThan(1000);
  expect(tooLarge.messages[0]?.content.parts[0]).toEqual(attachment);
});
