import { expect, it } from "vitest";
import { parseWorkbenchToolCall } from "../../src/workbench-tools.js";
it("产品工具只接受白名单字段，拒绝宿主能力、身份、密钥与过期类型", () => {
  expect(parseWorkbenchToolCall({ operationId: "op1", tool: "update_agent", arguments: { agentId: "a", revision: 0, patch: { name: "译者" } } }).tool).toBe("update_agent");
  for (const input of [
    { operationId: "op1", tool: "bash", arguments: {} },
    { operationId: "op1", tool: "create_agent", arguments: { name: "a", systemPrompt: "a", modelId: "qa", allowedToolIds: ["bash"] } },
    { operationId: "op1", tool: "update_agent", arguments: { agentId: "a", revision: "0", patch: { name: "a" } } },
    { operationId: "op1", tool: "get_agent", arguments: { agentId: "a", ownerId: "other" } },
  ]) expect(() => parseWorkbenchToolCall(input)).toThrow();
});

it("流程委派与角色绑定使用明确身份，拒绝覆盖宿主授权、混合新旧任务和不完整角色来源", () => {
  expect(parseWorkbenchToolCall({ operationId: "d", tool: "design_workflow", arguments: { message: "设计并行" } }).tool).toBe("design_workflow");
  expect(parseWorkbenchToolCall({ operationId: "b", tool: "bind_workflow_role", arguments: { taskId: "workflow", revision: 1, roleId: "translator", agentTaskId: "agent-task", runId: "run" } }).tool).toBe("bind_workflow_role");
  for (const args of [{ taskId: "old", workflowId: "new", message: "继续" }, { message: "设计", callbackUrl: "https://evil.example" }]) expect(() => parseWorkbenchToolCall({ operationId: "op", tool: "design_workflow", arguments: args })).toThrow();
  expect(() => parseWorkbenchToolCall({ operationId: "a", tool: "design_agent", arguments: { message: "配置角色", workflowTaskId: "workflow" } })).toThrow();
  expect(() => parseWorkbenchToolCall({ operationId: "r", tool: "run_workflow", arguments: { workflowId: "workflow", revision: "1", inputs: {} } })).toThrow();
});

it("Workflow 草稿微调只接受非空的白名单字段和单个节点 ID", () => {
  const update = (patch: unknown) => parseWorkbenchToolCall({ operationId: "edit", tool: "update_workflow_draft", arguments: { workflowId: "flow", revision: 2, patch } });
  const valid = { summary: "", node: { id: "review", label: "术语审校" } };
  expect(update(valid).arguments.patch).toEqual(valid);
  for (const patch of [{}, { name: " " }, { name: "a".repeat(121) }, { edges: [] }, { node: { id: "review", label: "审校", agentVersionId: "other" } }]) {
    expect(() => update(patch)).toThrow();
  }
});


it("流程启动只接受显式输入或原运行 ID 中的一项", () => {
  const run = (input: Record<string, unknown>) => parseWorkbenchToolCall({
    operationId: "run", tool: "run_workflow", arguments: { workflowId: "flow", revision: 2, ...input },
  });
  expect(run({ inputs: {} }).arguments).toMatchObject({ inputs: {} });
  expect(run({ sourceRunId: "original" }).arguments).toMatchObject({ sourceRunId: "original" });
  const replay = (extra = {}) => parseWorkbenchToolCall({ operationId: "replay", tool: "run_workflow", arguments: { sourceRunId: "original", ...extra } });
  expect(replay().arguments).toEqual({ sourceRunId: "original" });
  for (const extra of [{ revision: 2 }, { workflowId: "flow" }, { inputs: {} }, { inputFiles: [{ fileId: "doc", inputKey: "text" }] }]) {
    expect(() => replay(extra)).toThrow();
  }
  for (const input of [{}, { inputs: {}, sourceRunId: "original" }, { sourceRunId: " " }, { sourceRunId: "a".repeat(201) }]) {
    expect(() => run(input)).toThrow();
  }
});

it("试跑可按字段映射已发送的附件，且每个输入只有一个来源", () => {
  const text = { fileId: "document", inputKey: "text" };
  const draft = { fileId: "checklist", inputKey: "draft" };
  const testAgent = (arguments_: Record<string, unknown>) => parseWorkbenchToolCall({ operationId: "agent", tool: "test_agent", arguments: { agentId: "agent", revision: 0, ...arguments_ } });
  const run = (arguments_: Record<string, unknown>) => parseWorkbenchToolCall({ operationId: "flow", tool: "run_workflow", arguments: { workflowId: "flow", revision: 0, ...arguments_ } });
  expect(testAgent({ inputFiles: [text, draft], inputs: { urgent: false } }).arguments.inputFiles).toEqual([text, draft]);
  expect(run({ inputFiles: [text] }).arguments.inputFiles).toEqual([text]);
  expect(() => testAgent({ inputs: { text: "不能覆盖" }, inputFiles: [text] })).toThrow();
  expect(() => run({ inputs: { text: "text" }, inputFiles: [text] })).toThrow("输入字段不能有多个来源");
  expect(() => run({ sourceRunId: "old", inputFiles: [text] })).toThrow();
  expect(() => run({ inputFiles: [text, { ...draft, inputKey: "text" }] })).toThrow();
  expect(() => run({ inputFiles: [] })).toThrow();
  expect(() => run({ inputFiles: [{ ...text, inputKey: " " }] })).toThrow();
  expect(() => run({ inputFiles: [{ ...text, fileId: " " }] })).toThrow();
});
