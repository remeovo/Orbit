import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { WorkbenchActivity } from "./WorkbenchActivity";
import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
it("任务、操作失败与资源分别展示，失败记录不会渲染为成功", () => {
  const session: WorkbenchSessionView = { id: "s", type: "workbench", title: "方案", modelId: "qa", revision: 4, lifecycle: "active", createdAt: 1, updatedAt: 2,
    turns: [{ id: "t", sessionId: "s", ordinal: 1, baseRevision: 0, requestFingerprint: "hash", message: "建译者", modelId: "qa", status: "failed", startedAt: 1, error: { code: "WORKBENCH_TOOL_FAILED", message: "待核对" } }],
    tasks: [{ id: "task", sessionId: "s", turnId: "t", kind: "workflow-design", goal: "翻译设计", status: "awaiting_user", designSessionId: "design", resources: [], createdAt: 1, updatedAt: 2 }],
    resources: [{ type: "skill", id: "qa-skill", versionId: "1.0.0" }, { type: "workflow", id: "flow", revision: 1 }, { type: "agent", id: "created" }, { type: "run", id: "run" }],
    operations: [{ id: "op", sessionId: "s", turnId: "t", tool: "save_agent_design", requestFingerprint: "hash", arguments: {}, status: "reconciliation_required", reservedId: "reserved", resources: [], createdAt: 1, updatedAt: 2 }],
    history: { totalTurns: 1 }, lastSequence: 5 };
  const html = renderToStaticMarkup(createElement(WorkbenchActivity, { session, onDesign: () => {}, onAgent: () => {}, onRun: () => {}, onWorkflow: () => {}, onSkill: () => {} }));
  for (const text of ["查看 Skill", "流程子 Agent", "打开 Workflow 画布", "等待你继续", "查看方案", "失败", "WORKBENCH_TOOL_FAILED", "打开 Agent 与试跑", "查看运行结果"]) expect(html).toContain(text);
  expect(html).not.toContain("试跑通过");
});

it("无消息且无活动的已保存会话不占用欢迎区的布局空间", () => {
  const session: WorkbenchSessionView = {
    id: "s", type: "workbench", title: "空对话", modelId: "qa", revision: 0, lifecycle: "active",
    createdAt: 1, updatedAt: 1, turns: [], tasks: [], resources: [], operations: [],
    history: { totalTurns: 0 }, lastSequence: 1,
  };
  const html = renderToStaticMarkup(createElement(WorkbenchActivity, { session, onDesign: () => {}, onAgent: () => {}, onRun: () => {} }));
  expect(html).toBe("");
});
