import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { WorkbenchActivity } from "./WorkbenchActivity";
import { WorkbenchToolCalls } from "./WorkbenchToolCalls";

import type { WorkbenchOperation, WorkbenchSessionView } from "@orbit/runtime-contracts";
const actions = { onDesign: () => {}, onAgent: () => {}, onRun: () => {}, onWorkflow: () => {}, onSkill: () => {} };

it("任务、操作失败与资源分别展示，失败记录不会渲染为成功", () => {
  const session: WorkbenchSessionView = { id: "s", type: "workbench", title: "方案", modelId: "qa", revision: 4, lifecycle: "active", createdAt: 1, updatedAt: 2,
    turns: [{ id: "t", sessionId: "s", ordinal: 1, baseRevision: 0, requestFingerprint: "hash", message: "建译者", modelId: "qa", status: "failed", startedAt: 1, error: { code: "WORKBENCH_TOOL_FAILED", message: "待核对" } }],
    tasks: [{ id: "task", sessionId: "s", turnId: "t", kind: "workflow-design", goal: "翻译设计", status: "awaiting_user", designSessionId: "design", resources: [], createdAt: 1, updatedAt: 2 }],
    resources: [{ type: "skill", id: "qa-skill", versionId: "1.0.0" }, { type: "workflow", id: "flow", revision: 1 }, { type: "agent", id: "created" }, { type: "run", id: "run" }],
    operations: [{ id: "op", sessionId: "s", turnId: "t", tool: "save_agent_design", requestFingerprint: "hash", arguments: {}, status: "reconciliation_required", reservedId: "reserved", resources: [], createdAt: 1, updatedAt: 2 }],
    history: { totalTurns: 1 }, lastSequence: 5 };
  const html = renderToStaticMarkup(createElement(WorkbenchActivity, { session, turn: session.turns[0]!, active: false, ...actions }));
  for (const text of ["Workflow 方案", "等待你继续", "查看方案", "失败", "WORKBENCH_TOOL_FAILED"]) expect(html).toContain(text);
  for (const text of ["打开 Agent", "打开 Workflow", "查看 Skill", "查看结果"]) expect(html).not.toContain(text);
});


it("主助手上下文超限时提示已保存的子 Agent 方案和恢复入口", () => {
  const session: WorkbenchSessionView = { id: "s", type: "workbench", title: "方案", modelId: "qa", revision: 1, lifecycle: "active", createdAt: 1, updatedAt: 2,
    turns: [{ id: "t", sessionId: "s", ordinal: 1, baseRevision: 0, requestFingerprint: "hash", message: "设计助手", modelId: "qa", status: "failed", startedAt: 1, error: { code: "WORKBENCH_CONTEXT_LIMIT", message: "超出上下文" } }],
    tasks: [{ id: "task", sessionId: "s", turnId: "t", kind: "agent-design", goal: "产品拆解", status: "awaiting_user", designSessionId: "design", resources: [], createdAt: 1, updatedAt: 2 }],
    operations: [{ id: "op", sessionId: "s", turnId: "t", tool: "design_agent", requestFingerprint: "hash", arguments: {}, status: "succeeded", reservedId: "reserved", result: { plan: { name: "拆解助手" } }, resources: [], createdAt: 1, updatedAt: 2 }],
    resources: [], history: { totalTurns: 1 }, lastSequence: 1,
  };
  const html = renderToStaticMarkup(createElement(WorkbenchActivity, { session, turn: session.turns[0]!, active: false, ...actions }));
  expect(html).toContain("配置方案已保存，可点击「查看方案」继续");
  expect(html).not.toContain("Agent 卡片已保存");
  expect(html).not.toContain("WORKBENCH_CONTEXT_LIMIT");
});


it("每次试跑只显示在发起它的回合，重复资源只显示一次", () => {
  const turns: WorkbenchSessionView["turns"] = [1, 2, 3].map(ordinal => ({ id: `t${ordinal}`, ordinal,
    sessionId: "s", baseRevision: 0, requestFingerprint: "hash", modelId: "qa", message: "试跑", status: "succeeded", startedAt: 1 }));
  const operation = (ordinal: number, id: string, status: string): WorkbenchOperation => ({ id, sessionId: "s",
    turnId: `t${ordinal}`, tool: "test_agent", requestFingerprint: "hash", arguments: {}, status: "succeeded", reservedId: id,
    result: { status }, resources: [{ type: "run", id: `run-${ordinal}` }], createdAt: 1, updatedAt: 1 });
  const session: WorkbenchSessionView = { id: "s", type: "workbench", title: "试跑", modelId: "qa", revision: 1,
    lifecycle: "active", createdAt: 1, updatedAt: 1, turns, tasks: [], resources: [], history: { totalTurns: 3 }, lastSequence: 1,
    operations: [operation(1, "a", "running"), operation(2, "b", "succeeded"), operation(2, "c", "succeeded")] };
  const render = (index: number) => renderToStaticMarkup(createElement(WorkbenchActivity, { session, turn: turns[index]!, active: false, ...actions }));
  expect(render(0)).toContain('data-run-status="running"');
  const second = render(1);
  expect(second).toContain('data-run-status="succeeded"');
  expect(second).not.toContain('data-run-status="running"');
  expect(second.match(/查看结果/g)).toHaveLength(1);
  expect(render(2)).toBe("");
});

it("工具列表显示真实调用名、顺序与失败原因，空列表不占位置", () => {
  const operation = (tool: string, createdAt: number): WorkbenchOperation => ({
    id: tool, sessionId: "session", turnId: "turn", tool, requestFingerprint: "hash", status: "succeeded",
    arguments: { secret: "输入参数不展示" }, resources: [], reservedId: tool, createdAt, updatedAt: createdAt,
  });
  const operations: WorkbenchOperation[] = [
    { ...operation("test_agent", 2), status: "failed", error: { code: "RUN_FAILED", message: "试跑失败" } },
    operation("get_agent", 1),
  ];
  const html = renderToStaticMarkup(createElement(WorkbenchToolCalls, { operations, running: true, ordinal: 1 }));
  expect(html).toContain("本轮工具调用");
  expect(html.indexOf(">get_agent<")).toBeLessThan(html.indexOf(">test_agent<"));
  expect(html).toContain("试跑失败（RUN_FAILED）");
  expect(html).not.toContain("输入参数不展示");
  expect(renderToStaticMarkup(createElement(WorkbenchToolCalls, { operations: [], running: false, ordinal: 1 }))).toBe("");
});

it("无操作的普通回合不占布局，空间运行仍可从原回合打开记录", () => {
  const turn: WorkbenchSessionView["turns"][number] = {
    id: "t", sessionId: "s", ordinal: 1, baseRevision: 0, requestFingerprint: "csv", message: "汇总 CSV",
    modelId: "qa", status: "succeeded", startedAt: 1,
  };
  const session: WorkbenchSessionView = {
    id: "s", type: "workbench", title: "空间对话", modelId: "qa", revision: 1, lifecycle: "active",
    createdAt: 1, updatedAt: 1, turns: [turn], tasks: [], resources: [], operations: [],
    history: { totalTurns: 1 }, lastSequence: 1,
  };
  const props = { session, turn, active: false, ...actions };
  expect(renderToStaticMarkup(createElement(WorkbenchActivity, props))).toBe("");
  expect(renderToStaticMarkup(createElement(WorkbenchActivity, { ...props, onSpaceRun: () => {} }))).toContain("查看运行记录");
});
