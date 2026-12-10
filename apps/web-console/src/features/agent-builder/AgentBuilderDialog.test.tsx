import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentBuilderDialog } from "./AgentBuilderDialog";
const state = vi.hoisted(() => ({ error: "", loading: false }));
vi.mock("./use-agent-builder", () => ({ useAgentBuilder: () => ({ ...state, catalog: { models: [], skills: [] }, sessions: [], session: null, baseline: null, plan: null }) }));
vi.mock("./AgentBuilderChat", () => ({ AgentBuilderChat: () => <div>聊天区域</div> }));
const render = () => renderToStaticMarkup(<AgentBuilderDialog inline onClose={vi.fn()} onApplied={vi.fn()} onOpenAgent={vi.fn()} />);
beforeEach(() => { state.error = "";state.loading = false; });
it("目录连接失败时只展示真实故障，不误报用户没有配置模型", () => {
  state.error = "连接失败";
  const html = render();
  expect(html).toContain("连接失败");expect(html).not.toContain("打开模型配置");
  state.error = "";expect(render()).toContain("打开模型配置");
});
it("加载时不显示空目录提示，历史和方案默认收起，对话优先", () => {
  state.loading = true;
  const html = render();
  expect(html).toContain("正在读取");expect(html).not.toContain("打开模型配置");
  expect(html).toContain('id="ab-context" hidden=""');
  expect(html).toMatch(/aria-expanded="false" aria-haspopup="dialog"[^>]*>.*Agent 方案/);
  expect(html).not.toContain('aria-label="Agent 方案"');
});
