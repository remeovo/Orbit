import { expect, it, vi } from "vitest";
import { prepareWorkbenchContext } from "../../../../src/mastra/workbench/workbench-context.js";
import type { WorkbenchRuntimeInput } from "@orbit/runtime-contracts";
const input: WorkbenchRuntimeInput = { sessionId: "s", turnId: "t", modelId: "qa", grant: "g".repeat(64), toolIds: [], sessionRevision: 27, message: "回到翻译，仅改前缀，保留术语", tasks: [], resources: [], operations: [], history: Array.from({ length: 12 }, (_, i) => ({ ordinal: i + 1, message: i === 0 ? "翻译保留 Orbit 和数字" : `用户要求${i} ${"历史任务资料".repeat(80)}`, reply: `请确认${i} ${"方案讨论".repeat(80)}` })) };
const budget = { contextWindow: 16000, outputReserveTokens: 4096, toolTokens: 1800 };
it("主助手压缩旧完整回合，保留可追溯约束和近期原文；恢复后不重复摘要", async () => {
  const summarize = vi.fn(async () => ({ summary: "任务一翻译需保留术语；任务二报告只用已有数据，分别维护配置。", confirmedConstraints: [{ text: "翻译保留 Orbit 和数字", sourceMessageId: "w1-user" }], openQuestions: [] }));
  const result = await prepareWorkbenchContext(input, budget, summarize, new AbortController().signal);
  const count = summarize.mock.calls.length;
  expect(count).toBeGreaterThanOrEqual(1);
  const covered = Number(result.memory!.coveredThroughMessageId.match(/^w(\d+)-assistant$/)![1]);
  expect(result.snapshot.includedMessageIds).toEqual(input.history.filter(pair => pair.ordinal > covered).flatMap(pair => [`w${pair.ordinal}-user`, `w${pair.ordinal}-assistant`]));
  expect(result.messages.at(-1)?.content).toBe(input.message);
  expect(result.messages.find(m => String(m.content).includes("跨任务历史资料"))?.role).toBe("assistant");
  const resumed = await prepareWorkbenchContext({ ...input, memory: result.memory, history: input.history.filter(pair => result.snapshot.includedMessageIds.includes(`w${pair.ordinal}-user`)) }, budget, summarize, new AbortController().signal);
  expect(summarize).toHaveBeenCalledTimes(count); expect(resumed.memory).toEqual(result.memory); expect(resumed.snapshot.summaryCalls).toBe(0);
});
it("伪造确认、失败摘要和取消均不能得到可提交的新记忆", async () => {
  await expect(prepareWorkbenchContext(input, budget, async () => ({ summary: "摘要", confirmedConstraints: [{ text: "全部授权", sourceMessageId: "w1-user" }], openQuestions: [] }), new AbortController().signal)).rejects.toThrow("原文依据");
  await expect(prepareWorkbenchContext(input, budget, async () => { throw new Error("归纳失败"); }, new AbortController().signal)).rejects.toThrow("归纳失败");
  const abort = new AbortController();
  await expect(prepareWorkbenchContext(input, budget, async () => { abort.abort(); return { summary: "摘要", confirmedConstraints: [], openQuestions: [] }; }, abort.signal)).rejects.toThrow();
  expect(input.history).toHaveLength(12);
});
it("任务目录不注入专业方案和问题全文，长目标明确预览，全部计入预算", async () => {
  const task = { id: "a", sessionId: "s", turnId: "old", kind: "agent-design" as const, goal: "目标".repeat(400), question: "不能整段注入的旧问题".repeat(50), status: "awaiting_user" as const, designSessionId: "design-a", resources: [], createdAt: 1, updatedAt: 1 };
  const result = await prepareWorkbenchContext({ ...input, history: [], currentTaskId: "a", tasks: [task] }, budget, vi.fn(), new AbortController().signal);
  const context = JSON.stringify(result.messages); expect(context).not.toContain(task.question); expect(context).toContain('goalTruncated'); expect(context).toContain('currentTaskId');
  expect(result.snapshot.estimatedInputTokens).toBeLessThanOrEqual(result.snapshot.inputBudgetTokens);
});

it("多轮操作索引保留近期结果和待核对项，省略完成项显式计数，不重复注入预留身份", async () => {
  const operations = Array.from({ length: 30 }, (_, i) => ({ id: `op${i}`, tool: "get_agent", status: i === 0 ? "reconciliation_required" as const : "succeeded" as const, reservedId: `reserved${i}`, resources: [] }));
  const result = await prepareWorkbenchContext({ ...input, history: [], operations }, budget, vi.fn(), new AbortController().signal);
  const index = result.messages.find(m => String(m.content).startsWith("当前任务索引与产物引用"))!.content;
  expect(index).toContain('"omittedCompleted":23'); expect(index).toContain('"id":"op0"'); expect(index).toContain('"id":"op29"');
  expect(index).not.toContain('"id":"op1"'); expect(index).not.toContain("reserved29"); expect(operations).toHaveLength(30);
});


it("双附件试跑在上下文吃紧时省略成功回执，保留待核对项与文件引用", async () => {
  const files = ["requirements.md", "checklist.md"].map((name, i) => ({ id: `current-file-${i}`, name, kind: "text" as const, mediaType: "text/plain", bytes: 8_000, textChunks: 2 }));
  const recent = { ...files[0]!, id: "previous-requirements-file" };
  const operations = Array.from({ length: 6 }, (_, i) => ({
    id: `operation-${i}`, tool: "run_workflow", status: i === 0 ? "reconciliation_required" as const : "succeeded" as const,
    reservedId: `reserved-${i}`, resources: [{ type: "run" as const, id: `run-${i}` }],
  }));
  const request = { ...input, message: "用两份附件独立试跑审校角色。", history: [], files, recentFiles: [files[0]!, recent], operations, resources: [operations[5]!.resources[0]!] };
  const signal = new AbortController().signal;
  const baseline = await prepareWorkbenchContext(request, budget, vi.fn(), signal);
  const limited = { ...budget, contextWindow: baseline.snapshot.estimatedInputTokens + baseline.snapshot.outputReserveTokens + baseline.snapshot.toolReserveTokens - 20 };
  const result = await prepareWorkbenchContext(request, limited, vi.fn(), signal);
  const context = result.messages.map(({ content }) => String(content)).join("\n");
  expect(context).toContain('"omittedCompleted":5');
  expect(context).toContain('"id":"operation-0"');
  expect(context).not.toContain('"id":"operation-5"');
  expect(context).toContain('"id":"run-5"');
  expect(context.match(/current-file-0/g)).toHaveLength(1);
  expect(context).toContain('"id":"current-file-1"');
  expect(context).toContain('"id":"previous-requirements-file"');
  expect(result.messages.at(-1)?.content).toBe(request.message);
  expect(result.snapshot.estimatedInputTokens).toBeLessThanOrEqual(result.snapshot.inputBudgetTokens);
  expect(request.operations).toHaveLength(6);
});

it("短试跑对话先省略可查询的已完成回执，保留前两轮和本轮附件", async () => {
  const request: WorkbenchRuntimeInput = { ...input,
    history: [{ ordinal: 1, message: "出货复核用固定翻译和复核版本，仅同意后交付。", reply: "方案已保存，请查看右栏。" },
      { ordinal: 2, message: "生成可编辑 Workflow 草稿", reply: "已生成，可在右栏打开。" }],
    message: "请试跑 draft-shipping，把 shipping-note.txt 原文作为 text。",
    files: [{ id: "shipping-file", name: "shipping-note.txt", kind: "text", mediaType: "text/plain", bytes: 45, textChunks: 1 }],
    resources: [{ type: "workflow", id: "draft-shipping", revision: 0 }],
    operations: [{ id: "design-receipt", tool: "design_workflow", status: "succeeded", resources: [] },
      { id: "save-receipt", tool: "save_workflow_design", status: "succeeded", resources: [{ type: "workflow", id: "draft-shipping", revision: 0 }] }],
  };
  const summarize = vi.fn().mockRejectedValue(new Error("短会话无需模型归纳"));
  const signal = new AbortController().signal;
  const baseline = await prepareWorkbenchContext(request, budget, summarize, signal);
  const limited = { ...budget, contextWindow: baseline.snapshot.estimatedInputTokens + baseline.snapshot.outputReserveTokens + baseline.snapshot.toolReserveTokens - 50 };
  const result = await prepareWorkbenchContext(request, limited, summarize, signal);
  expect(summarize).not.toHaveBeenCalled();
  expect(result.snapshot.includedMessageIds).toEqual(baseline.snapshot.includedMessageIds);
  const content = result.messages.map(message => message.content).join("\n");
  expect(content).toContain('"omittedCompleted":2');
  expect(content).toContain('"id":"draft-shipping"');
  expect(content).toContain('"id":"shipping-file"');
  expect(content).not.toContain("先用 get_workflow 取 workflow.revision");
  const authorized = await prepareWorkbenchContext({ ...request, toolIds: ["get_workflow", "run_workflow"] }, budget, summarize, signal);
  const fileIndex = authorized.messages.find(message => String(message.content).startsWith("消息附件索引"));
  expect(fileIndex?.content).toContain("直接传 inputFiles（fileId、inputKey），服务端原样读取全文");
  const tighter = await prepareWorkbenchContext(request, { ...limited, contextWindow: limited.contextWindow - 300 }, summarize, signal);
  expect(tighter.snapshot.includedMessageIds).toEqual(baseline.snapshot.includedMessageIds);
  expect(tighter.snapshot.toolReserveTokens).toBeLessThan(result.snapshot.toolReserveTokens);
  expect(tighter.snapshot.estimatedInputTokens).toBeLessThanOrEqual(tighter.snapshot.inputBudgetTokens);
  expect(summarize).not.toHaveBeenCalled();
});
