import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { builtinNodeRegistry, type WorkflowDraft, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { WorkbenchRunTimeline } from "./WorkbenchRunTimeline";
import { WorkbenchRunOutput } from "./WorkbenchRunOutput";

it("节点使用启动时的名称和实际时间，未启动节点排在已执行节点后", () => {
  const start = builtinNodeRegistry.get("start")!;
  const config = start.createDefaultConfig();
  const definition: WorkflowDraft = {
    schemaVersion: 2, id: "workflow", name: "验收", summary: "", revision: 0, createdAt: 1, updatedAt: 1, edges: [],
    nodes: [{ id: "source", version: start.version, type: "start", kind: "builtin", label: "客户需求", position: { x: 0, y: 0 }, config, ports: start.createPorts(config) }],
  };
  const run: WorkflowRunSnapshot = {
    id: "run", workflowId: "workflow", mode: "draft", createdAt: 900, startedAt: 1000,
    status: "failed", inputs: {}, nodeRuns: {
      pending: { nodeId: "pending", status: "skipped", attempt: 0 },
      review: { nodeId: "review", status: "failed", attempt: 2, startedAt: 1300, finishedAt: 1400, error: { code: "FAILED", message: "无法生成报告" } },
      source: { nodeId: "source", status: "succeeded", attempt: 1, startedAt: 1005, durationMs: 20 },
    },
  };
  const html = renderToStaticMarkup(<WorkbenchRunTimeline run={run} definition={definition} />);
  expect(html.indexOf("客户需求")).toBeLessThan(html.indexOf(">review<"));
  expect(html.indexOf(">review<")).toBeLessThan(html.indexOf("已跳过"));
  for (const detail of ["+5 毫秒", "耗时 20 毫秒", "+300 毫秒", "耗时 100 毫秒", "第 2 次尝试", "无法生成报告（FAILED）"]) expect(html).toContain(detail);
});

it("单文本结果渲染成报告，多字段结果保留完整结构", () => {
  const report = { result: { text: "# 需求拆解\n\n- 登录\n\n![追踪](https://example.com/image.png)" } };
  const text = renderToStaticMarkup(<WorkbenchRunOutput output={report} />);
  expect(text).toContain("<h1>需求拆解</h1>");
  expect(text).toContain("<li>登录</li>");
  expect(text).not.toContain("<img");
  expect(text).toContain("原始 JSON");
  const object = renderToStaticMarkup(<WorkbenchRunOutput output={{ result: { text: "# 报告", confidence: 0.8 } }} />);
  expect(object).toContain("<dt>confidence</dt>");
  expect(object).toContain("0.8");
  expect(object).not.toContain("<h1>");
});
