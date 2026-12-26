import { expect, it, vi } from "vitest";
import { standardSchemaToJSONSchema } from "@mastra/core/schema";
import { createWorkbenchReplayTool, createWorkbenchTools, workbenchProductEndpoint } from "../../../../src/mastra/workbench/workbench-tools.js";
it("产品回调仅使用部署固定回环出口，拒绝外部域名、凭据和非 HTTP 协议", () => {
  expect(workbenchProductEndpoint({}).href).toBe("http://127.0.0.1:3182/api/workbench/internal/tools");
  expect(workbenchProductEndpoint({ ORBIT_WORKBENCH_BFF_URL: "http://localhost:43182" }).port).toBe("43182");
  for (const url of ["https://evil.example", "http://localhost.evil.example", "file:///etc/passwd", "http://secret@127.0.0.1:3182"]) expect(() => workbenchProductEndpoint({ ORBIT_WORKBENCH_BFF_URL: url })).toThrow();
});


it("新输入与历史复跑使用独立的工具参数", () => {
  const invoke = vi.fn();
  const tools = createWorkbenchTools({ toolIds: ["run_workflow"] }, invoke);
  const fresh = standardSchemaToJSONSchema(tools.run_workflow!.inputSchema!);
  const replay = standardSchemaToJSONSchema(createWorkbenchReplayTool("old-run", invoke).inputSchema!);
  expect(Object.keys(fresh.properties ?? {})).toEqual(["workflowId", "revision", "inputFiles", "inputs"]);
  expect(Object.keys(replay.properties ?? {})).toEqual(["sourceRunId"]);
  expect(replay.required).toEqual(["sourceRunId"]);
});

it("同一回合重复工具调用共用一次产品操作，并拒绝替换原运行", async () => {
  const receipt = { operationId: "operation", status: "succeeded" as const, result: { runId: "new-run", sourceRunId: "old-run" }, resources: [] };
  const invoke = vi.fn(async () => receipt);
  const tool = createWorkbenchReplayTool("old-run", invoke);
  await expect(tool.execute!({ sourceRunId: "different-run" }, {})).rejects.toThrow(/来源与本轮原运行不一致/);
  await expect(Promise.all([tool.execute!({ sourceRunId: "old-run" }, {}), tool.execute!({ sourceRunId: "old-run" }, {})])).resolves.toEqual([receipt, receipt]);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("run_workflow", { sourceRunId: "old-run" }, "workflow-replay");
});
