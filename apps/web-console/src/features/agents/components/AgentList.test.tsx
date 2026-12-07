import { describe, expect, it, vi } from "vitest";
import { AgentList } from "./AgentList";
import { defaultAgentProfileInput } from "../../../api/agents";
import { renderToStaticMarkup } from "react-dom/server";

const statusData = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
vi.mock("../hooks/use-agent-list-status", () => ({ useAgentListStatus: () => statusData.values }));
const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useState: (initial: unknown) => { const i=hooks.cursor++;if (!(i in hooks.values)) hooks.values[i]=typeof initial === "function" ? initial() : initial;return [hooks.values[i], (value: unknown) => { hooks.values[i]=value; }]; } }));
function find(element: any, predicate: (element: any) => boolean): any {
  if (!element || typeof element !== "object") return;
  if (predicate(element)) return element;
  for (const child of [element.props?.children].flat(Infinity)) {
    const result = find(child, predicate);
    if (result) return result;
  }
}

describe("Agent 列表导航", () => {
  it("点击行的空白或普通单元格进入详情，按钮只触发一次且保留键盘入口", () => {
    const agent = { ...defaultAgentProfileInput, id: "agent-1", name: "翻译", createdAt: 1, updatedAt: 1 };
    const onOpen = vi.fn();
    hooks.values=["all","updated","list"];hooks.cursor=0;
    const tree = AgentList({ active: true, agents: [agent], query: "", error: null, onOpen, onRefresh: vi.fn(), onClearQuery: vi.fn(), onCreate: vi.fn() });
    const table = find(tree, element => element.type?.name === "Table");
    const [row] = table.props.data;
    table.props.onRowClick(row);
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledWith(agent);
    const button = table.props.columns.find((column: { key: string }) => column.key === "action").cell(row);
    expect(button.props["aria-label"]).toBe("查看 翻译");
    const stopPropagation = vi.fn();
    onOpen.mockClear();
    button.props.onClick({ stopPropagation });
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledWith(agent);
    expect(renderToStaticMarkup(tree)).toContain('agent-row-name');
  });
});

it("默认以模板卡片展示真实 Agent，可切换列表并保持筛选", () => {
  hooks.values=[];hooks.cursor=0;
  const agent = { ...defaultAgentProfileInput, id: "agent-grid", name: "术语翻译", description: "翻译领域术语", createdAt: 1, updatedAt: 1 };
  const props = { active:true,agents:[agent],query:"术语",error:null,onOpen:vi.fn(),onRefresh:vi.fn(),onClearQuery:vi.fn(), onCreate:vi.fn() };
  const render=() => { hooks.cursor=0;return AgentList(props); };
  const grid = renderToStaticMarkup(render());
  for (const slot of ["card-header", "card-title", "card-description", "card-action", "card-content", "card-footer"]) {
    expect(grid).toContain(`data-slot="${slot}"`);
  }
  expect(grid).toContain('aria-label="打开 术语翻译"');
  const toggle=find(render(), el => el.type?.name === "CollectionViewToggle");
  toggle.props.onChange("list");
  expect(renderToStaticMarkup(render())).toContain("compact-agent-table");
  expect(renderToStaticMarkup(render())).toContain("术语翻译");
});

it("卡片视图保留配置变更后的重新试跑提示", () => {
  hooks.values = [];hooks.cursor = 0;
  statusData.values = { "updated-agent": { versions: 1, latest: { run: { status: "succeeded", createdAt: 1 } } } };
  const agent = { ...defaultAgentProfileInput, id: "updated-agent", name: "翻译", createdAt: 1, updatedAt: 2 };
  const markup = renderToStaticMarkup(AgentList({ active: true, agents: [agent], query: "", error: null, onOpen: vi.fn(), onRefresh: vi.fn(), onClearQuery: vi.fn(), onCreate: vi.fn() }));
  expect(markup).toContain("最近运行成功 · 配置已更新，建议重试");
  statusData.values = {};
});

it("空目录可以通过工具栏打开新建 Agent 页面", () => {
  hooks.values=[];hooks.cursor=0;
  const onCreate = vi.fn();
  const tree = AgentList({ active: true, agents: [], query: "", error: null, onOpen: vi.fn(),
    onRefresh: vi.fn(), onClearQuery: vi.fn(), onCreate });
  const toolbar = find(tree, element => element.props?.className === "collection-toolbar");
  const button = find(toolbar, element => element.props?.onClick === onCreate);
  expect(renderToStaticMarkup(button)).toContain("新建 Agent");
  button.props.onClick();
  expect(onCreate).toHaveBeenCalledOnce();
});
