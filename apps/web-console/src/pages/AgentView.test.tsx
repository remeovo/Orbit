import { Children, isValidElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { AgentView } from "./AgentView";
import { AgentList } from "../features/agents/components/AgentList";
import { Drawer } from "../components/beui/components/motion/drawer";
import { defaultAgentProfileInput, type AgentProfile } from "../api/index";

const hooks = vi.hoisted(() => ({ selected: null as string | null }));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useState: () => [hooks.selected, (id: string | null) => { hooks.selected = id; }],
}));

const saved: AgentProfile = {
  ...defaultAgentProfileInput, id: "qa-agent", name: "验收 Agent", systemPrompt: "测试职责",
  createdAt: 1, updatedAt: 1,
};
const props = {
  active: true, agents: [saved], error: null, query: "",
  onCreate: vi.fn(), onClearQuery: vi.fn(), onRefresh: vi.fn(), onCloseRequestedAgent: vi.fn(), onChat: vi.fn(),
};

beforeEach(() => { hooks.selected = null; vi.clearAllMocks(); });

it("目录点击打开已保存配置的详情抽屉", () => {
  const [list, closed] = AgentView(props).props.children;
  expect(list.type).toBe(AgentList);
  expect(closed.type).toBe(Drawer);
  expect(closed.props.open).toBe(false);
  list.props.onOpen(saved);
  const [, drawer] = AgentView(props).props.children;
  expect(drawer.props.open).toBe(true);
  expect(drawer.props.ariaLabel).toBe("Agent 详情");
  drawer.props.onOpenChange(false);
  expect(AgentView(props).props.children[1].props.open).toBe(false);
});

it("详情可打开指定 Agent 对话，离开目录时隐藏抽屉", () => {
  const [, drawer] = AgentView({ ...props, requestedAgentId: saved.id }).props.children;
  const footer = drawer.props.children.props.children[2];
  const chat = Children.toArray(footer.props.children).find(child => isValidElement<{ onClick: () => void; children: unknown }>(child)
    && Array.isArray(child.props.children) && child.props.children.includes("在对话中打开"));
  if (!isValidElement<{ onClick: () => void }>(chat)) throw new Error("缺少对话入口");
  chat.props.onClick();
  expect(props.onChat).toHaveBeenCalledWith(saved);
  expect(AgentView({ ...props, active: false, requestedAgentId: saved.id }).props.children[1].props.open).toBe(false);
});
