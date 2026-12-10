import { beforeEach, expect, it, vi } from "vitest";
import { useAgents } from "./use-agents";
import { defaultAgentProfileInput, fetchAgents, type AgentProfile } from "../../../api/index";
const hooks = vi.hoisted(() => ({ values: [] as unknown[], refs: [] as Array<{ current: unknown }>, cursor: 0, refCursor: 0 }));
vi.mock("react", () => ({
  useEffect: () => {},
  useState: (initial: unknown) => { const i=hooks.cursor++;if (!(i in hooks.values)) hooks.values[i]=initial;return [hooks.values[i], (next: unknown) => { hooks.values[i]=typeof next === "function" ? next(hooks.values[i]) : next; }]; },
  useRef: (value: unknown) => hooks.refs[hooks.refCursor++] ??= { current: value },
  useMemo: (read: () => unknown) => read(),
}));
vi.mock("../../../api/index", async original => ({ ...await original<typeof import("../../../api/index")>(), fetchAgents: vi.fn() }));
const first: AgentProfile = { ...defaultAgentProfileInput, revision: 0, id: "first", name: "原 Agent", systemPrompt: "原职责", createdAt: 1, updatedAt: 1 };
const second: AgentProfile = { ...first, id: "second", name: "AI 创建 Agent" };
const render = () => { hooks.cursor=0;hooks.refCursor=0;return useAgents(); };
beforeEach(() => { hooks.values=[];hooks.refs=[];vi.resetAllMocks(); });
it("刷新未完成时选中新卡片，旧列表快照不能移除新选中的 Agent", async () => {
  vi.mocked(fetchAgents).mockResolvedValue([first, second]);await render().refreshAgentsSafely(true);
  let finish!: (value: AgentProfile[]) => void;
  vi.mocked(fetchAgents).mockReturnValue(new Promise(resolve => { finish=resolve; }));
  const pending=render().refreshAgentsSafely(true);
  render().selectAgent(second);
  finish([first]);await pending;
  expect(render().activeAgent?.id).toBe(second.id);
  expect(render().activeAgentId).toBe(second.id);
  expect(render().agentDraft.name).toBe(second.name);
});
it("刷新未完成时开始新建或编辑草稿，不覆盖新输入", async () => {
  vi.mocked(fetchAgents).mockResolvedValue([first]);await render().refreshAgentsSafely(true);
  let finish!: (value: AgentProfile[]) => void;
  vi.mocked(fetchAgents).mockReturnValue(new Promise(resolve => { finish=resolve; }));
  const pending=render().refreshAgentsSafely(true);
  render().handleCreateAgent();render().handleAgentDraftChange({ ...defaultAgentProfileInput, name: "未保存的新设计" });
  finish([first]);await pending;
  expect(render().isNewAgentDraft).toBe(true);
  expect(render().agentDraft.name).toBe("未保存的新设计");
});
it("较早发出的列表请求晚返回时不能覆盖最新列表", async () => {
  let finish!: (value: AgentProfile[]) => void;
  vi.mocked(fetchAgents).mockReturnValueOnce(new Promise(resolve => { finish=resolve; })).mockResolvedValueOnce([second,first]);
  const pending=render().refreshAgentsSafely(true);
  await render().refreshAgentsSafely(true);finish([first]);await pending;
  expect(render().agents.map(agent=>agent.id)).toEqual([second.id,first.id]);
  expect(render().activeAgentId).toBe(second.id);
});
it("切换卡片清理上张卡片的错误", async () => {
  vi.mocked(fetchAgents).mockRejectedValue(new Error("旧卡片请求失败"));await render().refreshAgentsSafely(true);
  expect(render().agentError).toBeTruthy();render().selectAgent(second);expect(render().agentError).toBeNull();
});

it("切换卡片或刷新列表后仍保留各自未保存的编辑，显式重置才丢弃", async () => {
  vi.mocked(fetchAgents).mockResolvedValue([first, second]);
  await render().refreshAgentsSafely(true);
  render().handleAgentDraftChange({ ...render().agentDraft, systemPrompt: "未保存的新职责" });
  render().selectAgent(second);render().selectAgent(first);
  expect(render().agentDraft.systemPrompt).toBe("未保存的新职责");
  await render().refreshAgentsSafely(true);
  expect(render().agentDraft.systemPrompt).toBe("未保存的新职责");
  render().discardAgentDraft();
  expect(render().agentDraft.systemPrompt).toBe(first.systemPrompt);
});

it("重置手动草稿后仍可继续创建 Agent", async () => {
  vi.mocked(fetchAgents).mockResolvedValue([first]);
  await render().refreshAgentsSafely(true);
  render().handleCreateAgent();
  render().handleAgentDraftChange({ ...defaultAgentProfileInput, name: "新配置" });

  render().discardAgentDraft();

  expect(render().activeAgent).toBeNull();
  expect(render().isNewAgentDraft).toBe(true);
  expect(render().agentDraft).toEqual(defaultAgentProfileInput);
});
