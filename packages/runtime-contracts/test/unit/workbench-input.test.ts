import { expect, it } from "vitest";
import { parseWorkbenchCreate, parseWorkbenchMessage, parseWorkbenchPage } from "../../src/workbench-input.js";

it("主会话显式输入拒绝越权字段、空模型和浏览器伪造执行状态", () => {
  expect(parseWorkbenchCreate({ modelId: "connection:qa" })).toEqual({ modelId: "connection:qa", title: "新任务" });
  for (const value of [{}, { modelId: " " }, { modelId: "qa", allowedToolIds: ["bash"] }, { modelId: "qa", type: "chat" }]) expect(() => parseWorkbenchCreate(value)).toThrow();
  expect(parseWorkbenchMessage({ turnId: "turn-1", revision: 0, message: "  创建译者  " })).toEqual({ turnId: "turn-1", revision: 0, message: "创建译者" });
  for (const value of [{ turnId: "t", revision: -1, message: "x" }, { turnId: "t", revision: 0, message: "" }, { turnId: "t", revision: 0, message: "x", status: "succeeded" }, { turnId: "../other", revision: 0, message: "x" }]) expect(() => parseWorkbenchMessage(value)).toThrow();
});
it("右栏生成草稿只接受任务和已确认设计修订", () => {
  const request = { turnId: "save-1", revision: 3, message: "生成草稿", saveWorkflowDraft: { taskId: "task-1", revision: 2 } };
  expect(parseWorkbenchMessage(request)).toEqual(request);
  for (const input of [
    { ...request, fileIds: ["file-1"] },
    { ...request, workflowRun: { versionId: "published" } },
    { ...request, spaceRun: { versionId: "published", inputIds: ["csv"] } },
    { ...request, saveWorkflowDraft: { taskId: "task-1", revision: "2" } },
    { ...request, saveWorkflowDraft: { ...request.saveWorkflowDraft, workflowId: "forged" } },
  ]) expect(() => parseWorkbenchMessage(input)).toThrow();
});
it("右栏复跑只接受原运行标识，不允许同时选附件、空间任务或生成草稿", () => {
  const request = { turnId: "turn", revision: 1, message: "按原输入复跑", replayWorkflowRun: "past-run" };
  expect(parseWorkbenchMessage(request)).toEqual(request);
  for (const input of [{ replayWorkflowRun: "../past-run" }, { replayWorkflowRun: { id: "past-run" } },
    { fileIds: ["new-file"] }, { workflowRun: { versionId: "published" } },
    { spaceRun: { versionId: "published", inputIds: ["csv"] } }, { saveWorkflowDraft: { taskId: "task", revision: 2 } }]) {
    expect(() => parseWorkbenchMessage({ ...request, ...input })).toThrow();
  }
});
it("空间 Workflow 只接受固定版本和有限的显式参数", () => {
  const request = { turnId: "turn", revision: 1, message: "私有备注" };
  const workflowRun = { versionId: "published", inputs: { period: "2026-12" } };
  expect(parseWorkbenchMessage({ ...request, workflowRun })).toEqual({ ...request, workflowRun });
  const withFiles = { ...workflowRun, fileIds: ["file-2", "file-1"], outputName: "result.csv" };
  expect(parseWorkbenchMessage({ ...request, workflowRun: withFiles })).toEqual({ ...request, workflowRun: withFiles });
  for (const selection of [{ ...withFiles, fileIds: ["file-1", "file-1"] }, { ...withFiles, fileIds: ["file-1", "file-2", "file-3"] },
    { ...withFiles, fileIds: ["../other"] }, { ...withFiles, inputs: { spaceFiles: [] } }, { ...workflowRun, runId: "forged" }, { ...workflowRun, workflowId: "forged" },
    { ...workflowRun, inputs: [] }, { ...workflowRun, inputs: { content: "x".repeat(262_144) } },
    { ...workflowRun, versionId: "../forged" }]) {
    expect(() => parseWorkbenchMessage({ ...request, workflowRun: selection })).toThrow();
  }
  expect(() => parseWorkbenchMessage({ ...request, workflowRun, spaceRun: { versionId: "agent", inputIds: ["csv"] } })).toThrow();
});
it("分页限定实际条数，拒绝负游标、浮点、非法状态和超限读取", () => {
  expect(parseWorkbenchPage({ limit: "2", after: "3" })).toEqual({ limit: 2, after: 3, lifecycle: "active" });
  for (const value of [{ limit: "51" }, { limit: "1.5" }, { after: "-1" }, { lifecycle: "all" }, { limit: "" }]) expect(() => parseWorkbenchPage(value)).toThrow();
});
it("枚举必须是原始字符串，数组与对象不能伪装为合法类型", async () => {
  const { parseWorkbenchResource } = await import("../../src/workbench-input.js");
  expect(() => parseWorkbenchPage({ lifecycle: ["active"] })).toThrow();
  expect(() => parseWorkbenchResource({ type: ["agent"], id: "card" })).toThrow();
});
it("生命周期只接受绑定修订的状态变更", async () => {
  const { parseWorkbenchLifecycle } = await import("../../src/workbench-input.js");
  expect(parseWorkbenchLifecycle({ revision: 0, lifecycle: "archived" })).toEqual({ revision: 0, lifecycle: "archived" });
  for (const value of [null, { revision: "0", lifecycle: "active" }, { revision: 0, lifecycle: ["active"] }, { revision: 0, lifecycle: "active", ownerId: "forged" }]) expect(() => parseWorkbenchLifecycle(value)).toThrow();
});
