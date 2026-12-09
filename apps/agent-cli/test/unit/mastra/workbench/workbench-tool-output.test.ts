import { expect, it } from "vitest";
import { workbenchToolOutput } from "../../../../src/mastra/workbench/workbench-tool-output.js";
it("写操作保留真实引用、用量和后续查询入口，不重复注入方案与卡片正文", () => {
  const plan = { name: "翻译", description: "翻译资料", modelId: "qa", skillIds: [], systemPrompt: "很长的职责正文", preferences: "很长的偏好正文" };
  const result = workbenchToolOutput("design_agent", { taskId: "task", revision: 3, plan, appliedPlan: plan, reply: "前缀待确认", executionUsage: { calls: 2, reservedTokens: 9000, toolCalls: 1 } });
  expect(result).toMatchObject({ taskId: "task", revision: 3, detailTool: "get_agent_design", reply: "前缀待确认", executionUsage: { calls: 2 } });
  expect(JSON.stringify(result)).not.toContain("正文");
  expect(workbenchToolOutput("get_agent_design", { plan })).toEqual({ plan });
  expect(workbenchToolOutput("create_agent", { agent: { id: "a", revision: 1, name: "译者", systemPrompt: "正文" } })).toMatchObject({ agent: { id: "a", revision: 1 }, detailTool: "get_agent" });
});

it("保留方案正文和修订，移除重复画像并限制设计回执预览", () => {
  const plan = { systemPrompt: "保留供审阅的提示词" };
  const profile = { behavior: "重复画像" };
  expect(workbenchToolOutput("get_agent_design", { revision: 3, plan, profile })).toEqual({ revision: 3, plan });

  const reply = "设计说明".repeat(200);
  const output = workbenchToolOutput("design_workflow", { revision: 4, reply, design: { openQuestions: ["输入是什么？"] } });
  expect(output).toEqual({ revision: 4, reply: reply.slice(0, 480), replyTruncated: true, design: { openQuestions: ["输入是什么？"] } });
});
