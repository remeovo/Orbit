import { expect, it } from "vitest";
import { workbenchToolOutput } from "../../../../src/mastra/workbench/workbench-tool-output.js";
it("写操作保留真实引用、用量和后续查询入口，不重复注入方案与卡片正文", () => {
  const plan = { name: "翻译", description: "翻译资料", modelId: "qa", skillIds: [], systemPrompt: "很长的职责正文", preferences: "很长的偏好正文" };
  const result = workbenchToolOutput("design_agent", { taskId: "task", revision: 3, plan, appliedPlan: plan, reply: "前缀待确认", executionUsage: { calls: 2, reservedTokens: 9000, toolCalls: 1 } });
  expect(result).toMatchObject({ taskId: "task", revision: 3, detailTool: "get_agent_design", reply: "前缀待确认", executionUsage: { calls: 2 } });
  expect(JSON.stringify(result)).not.toContain("正文");
  expect(workbenchToolOutput("get_agent_design", { plan }, { includePlan: true })).toEqual({ plan });
  expect(workbenchToolOutput("create_agent", { agent: { id: "a", revision: 1, name: "译者", systemPrompt: "正文" } })).toMatchObject({ agent: { id: "a", revision: 1 }, detailTool: "get_agent" });
});

it("默认读取轻量方案摘要，按需读取完整方案和问题，始终移除重复画像", () => {
  const plan = { name: "产品需求拆解助手", systemPrompt: "保留供审阅的提示词" };
  const profile = { behavior: "重复画像" };
  const result = { taskId: "task", revision: 3, plan, profile, goal: "产品需求拆解", question: "下一步确认" };
  const summary = workbenchToolOutput("get_agent_design", result);
  expect(summary).toMatchObject({ taskId: "task", revision: 3, planSummary: { name: plan.name }, questionPreview: result.question });
  expect(JSON.stringify(summary)).not.toMatch(/保留供审阅的提示词|重复画像|产品需求拆解"/);
  const details = workbenchToolOutput("get_agent_design", result, { includePlan: true });
  expect(details).toEqual({ taskId: "task", revision: 3, plan, goal: result.goal, question: result.question });

  const reply = "设计说明".repeat(200);
  const output = workbenchToolOutput("design_workflow", { revision: 4, reply, design: { openQuestions: ["输入是什么？"], nodes: [{ id: "start", label: "流程入口" }] } });
  expect(output).toEqual({ revision: 4, design: { openQuestions: ["输入是什么？"] } });
  expect(workbenchToolOutput("design_workflow", { revision: 4, reply, design: null }))
    .toEqual({ revision: 4, design: null, reply: reply.slice(0, 480), replyTruncated: true });
  const expanded = { id: "review", agentVersionId: "review-v1", purpose: "出货条款原样保留", testInputs: { text: "Orbit shipped 37 items." }, needsAgent: false };
  const outputs = [{ id: "text", dataType: "string", sourceNodeLabel: "复核", source: { scope: "node-output", nodeId: "review", portId: "result", path: ["text"] } }];
  const savedResult = { taskId: "flow", revision: 4, reply, executionUsage: { calls: 3 }, design: {
    name: "出货复核", summary: "设计说明正文", canSaveDraft: true, openQuestions: [], roles: [expanded], outputs,
  } };
  expect(workbenchToolOutput("design_workflow", savedResult)).toEqual({ taskId: "flow", revision: 4, design: {
    name: "出货复核", canSaveDraft: true, openQuestions: [], roles: [{ id: "review", agentVersionId: "review-v1", needsAgent: false }], outputs,
  } });
  expect(workbenchToolOutput("get_workflow_design", savedResult, { roleId: "review" })).toEqual(savedResult);
  expect(workbenchToolOutput("save_workflow_design", { revision: 4, workflowDraftId: "draft", design: { nodes: [{ id: "start" }] } }))
    .toEqual({ taskId: undefined, designSessionId: undefined, revision: 4, workflowDraftId: "draft", detailTool: "get_workflow" });
});
