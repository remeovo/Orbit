import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AgentBuilderOperations } from "./AgentBuilderOperations";
const operation = { tool: "update_agent_plan", status: "succeeded" as const, detail: "已修改候选", fields: ["name"], call: { callId: "call-1", turnId: "t1", index: 1, startedAt: 10, finishedAt: 15, durationMs: 5, effect: "candidate" as const } };
it("工具成功展示候选语义、耗时与关联，成功消息另标方案已提交", () => {
  const candidate = renderToStaticMarkup(<AgentBuilderOperations operations={[operation]} />);
  expect(candidate).toContain("候选方案操作"); expect(candidate).toContain("5 ms"); expect(candidate).toContain("call-1");
  expect(candidate).not.toContain("已提交方案操作");
  expect(renderToStaticMarkup(<AgentBuilderOperations operations={[operation]} committed />)).toContain("已提交方案操作");
});
it("工具失败可见但不回显原始参数；旧操作不伪造耗时", () => {
  const { call: _call, ...legacy } = operation;
  expect(renderToStaticMarkup(<AgentBuilderOperations operations={[legacy]} />)).not.toContain("ms");
  const failed = { ...operation, status: "failed" as const, fields: [], error: { code: "BUILDER_TOOL_REJECTED", message: "参数被拒绝" } };
  expect(renderToStaticMarkup(<AgentBuilderOperations operations={[failed]} />)).toContain("BUILDER_TOOL_REJECTED");
});
