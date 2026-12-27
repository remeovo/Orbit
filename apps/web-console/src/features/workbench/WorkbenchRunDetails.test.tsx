import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { builtinNodeRegistry, type WorkflowDraft, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { WorkbenchRunTimeline } from "./WorkbenchRunTimeline";
import { WorkbenchRunNodeDetails } from "./WorkbenchRunNodeDetails";
import { WorkbenchRunOutput } from "./WorkbenchRunOutput";
import { WorkbenchRunDetails } from "./WorkbenchRunDetails";
import { useWorkbenchRun } from "./use-workbench-run";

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

it("执行过的节点提供可展开入口，跳过节点没有可展开的空详情", () => {
  const run: WorkflowRunSnapshot = {
    id: "run", workflowId: "workflow", mode: "draft", status: "succeeded", createdAt: 1, inputs: {},
    nodeRuns: {
      review: { nodeId: "review", status: "succeeded", attempt: 1, input: { text: "实际输入" }, output: { result: "实际输出" } },
      skipped: { nodeId: "skipped", status: "skipped", attempt: 0 },
    },
  };
  const html = renderToStaticMarkup(<WorkbenchRunTimeline run={run} />);
  expect(html.match(/aria-expanded="false"/g)).toHaveLength(1);
  expect(html).toContain("查看 review 的节点详情");
  expect(html).not.toContain("实际输入");
  expect(html).not.toContain("查看 skipped 的节点详情");
});

it("失败节点详情显示本次入参、结构化错误和实际绑定的版本", () => {
  const step = { nodeId: "review", status: "failed" as const, attempt: 2, childRunId: "second",
    input: { text: "Orbit-NODE-57" }, error: { code: "INVALID_OUTPUT", message: "字段校验失败", details: { field: "text" } } };
  const run: WorkflowRunSnapshot = {
    id: "run", workflowId: "workflow", mode: "draft", status: "failed", createdAt: 1, inputs: {}, nodeRuns: { review: step },
    childRuns: {
      first: { childRunId: "first", parentNodeId: "review", status: "failed", agentVersion: { id: "version-old", agentProfileId: "reviewer", version: 1, contentHash: "old-hash" } },
      second: { childRunId: "second", parentNodeId: "review", status: "failed", agentVersion: { id: "version-executed", agentProfileId: "reviewer", version: 2, contentHash: "hash" } },
    },
  };
  const html = renderToStaticMarkup(<WorkbenchRunNodeDetails id="review" step={step} run={run} />);
  for (const item of ["Orbit-NODE-57", "错误详情", "&quot;field&quot;: &quot;text&quot;", "version-executed", "暂无节点输出记录"]) expect(html).toContain(item);
  expect(html).not.toContain("version-old");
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

vi.mock("./use-workbench-run", async (load) => ({
  ...await load<typeof import("./use-workbench-run")>(),
  useWorkbenchRun: vi.fn(),
}));

const snapshot: WorkflowRunSnapshot = {
  id: "run-a", workflowId: "flow-a", mode: "draft", status: "running", createdAt: 1, inputs: {}, nodeRuns: {},
};

function render(run: WorkflowRunSnapshot, error = "", onReplay?: () => void) {
  vi.mocked(useWorkbenchRun).mockReturnValue({ run, error, refresh: vi.fn(), applySnapshot: vi.fn() });
  return renderToStaticMarkup(<WorkbenchRunDetails runId={run.id} active onReplay={onReplay} />);
}

describe("工作台运行控制", () => {
  it("暂停时展示当前审批节点的输入与两个决定，并允许取消本次运行", () => {
    const html = render({ ...snapshot, status: "waiting", waiting: {
      nodeId: "check", reason: "等待人工核验", waiting: {
        kind: "approval", interruptId: "interrupt-1", approvalRequestId: "interrupt-1", deadline: Date.UTC(2030, 0, 1),
        displayFields: [{ id: "subject", label: "单据号", value: "ORBIT-57" }],
        decisionSchema: { type: "object", properties: { comment: { type: "string", title: "核验意见" } }, required: ["comment"] },
      },
    } });
    for (const text of ["同意并继续", "拒绝并继续", "取消本次运行", "ORBIT-57", "核验意见"]) expect(html).toContain(text);
  });

  it("故障检查点提供继续原运行的操作，审批入口只用于审批状态", () => {
    const html = render({ ...snapshot, status: "waiting", waiting: {
      nodeId: "review", reason: "执行进程已退出", recovery: { id: "pending-recovery" },
    } });
    for (const label of ["在「review」中断", "继续运行", "可能再次调用模型"]) expect(html).toContain(label);
    expect(html).not.toContain("同意并继续");
    expect(render(snapshot)).not.toContain("继续运行");
  });

  it("只在提供复跑操作的终态草稿显示按原输入复跑按钮", () => {
    const finished = { ...snapshot, status: "succeeded" as const };
    const onReplay = vi.fn();
    expect(render(finished, "", onReplay)).toContain("按原输入复跑");
    expect(render(finished, "读取失败", onReplay)).toMatch(/<button[^>]*disabled=""[^>]*>按原输入复跑/);
    expect(render(finished)).not.toContain("按原输入复跑");
    expect(render(snapshot, "", onReplay)).not.toContain("按原输入复跑");
    expect(render({ ...finished, mode: "production" }, "", onReplay)).not.toContain("按原输入复跑");
  });

  it("只允许对活动运行取消，状态读取失败时停用操作", () => {
    expect(render(snapshot)).toContain("取消本次运行");
    expect(render(snapshot, "读取失败")).toMatch(/<button[^>]*disabled=""[^>]*>取消本次运行/);
    expect(render({ ...snapshot, status: "succeeded" })).not.toContain("取消本次运行");
    const cancelled = render({ ...snapshot, status: "cancelled", error: { code: "RUNTIME_CANCELLED", message: "Workflow run 已取消。" } });
    expect(cancelled).toContain("已取消");
    expect(cancelled).not.toContain("RUNTIME_CANCELLED");
  });
});
