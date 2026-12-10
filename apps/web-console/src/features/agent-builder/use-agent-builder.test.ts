import { beforeEach, expect, it, vi } from "vitest";
import { fetchAgents, defaultAgentProfileInput } from "../../api/agents";
import { useAgentBuilder } from "./use-agent-builder";
import { agentBuilderApi as api, type AgentBuilderSession } from "../../api/agent-builder";
const state = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0, refs: [] as Array<{ current: unknown }>, refCursor: 0, effect: undefined as undefined | (() => () => void) }));
vi.mock("react", () => ({ useState: (initial: unknown) => { const index = state.cursor++;if (!(index in state.values)) state.values[index] = initial;return [state.values[index], (value: unknown) => { state.values[index] = typeof value === 'function' ? value(state.values[index]) : value; }]; }, useRef: (value: unknown) => { const index = state.refCursor++;return state.refs[index] ??= { current: value }; }, useEffect: (effect: () => () => void) => { state.effect = effect; } }));
vi.mock("../../api/agent-builder", () => ({ agentBuilderApi: { catalog: vi.fn(), list: vi.fn(), get: vi.fn(), create: vi.fn(), plan: vi.fn(), apply: vi.fn(), turn: vi.fn() } }));
vi.mock("../../api/agents", async original => ({ ...await original<typeof import("../../api/agents")>(), fetchAgents: vi.fn() }));
const plan = { name: "翻译", description: "", systemPrompt: "翻译英文", preferences: "简洁", modelId: "qa", skillIds: [] };
const session: AgentBuilderSession = { id: "s1", title: "翻译", revision: 0, modelId: "qa", plan, messages: [], operations: [], agentId: "a1", createdAt: 1, updatedAt: 1 };
function render() { state.cursor = 0;state.refCursor = 0;return useAgentBuilder(); }
const settle = async () => { for (let i = 0;i < 12;i++) await Promise.resolve(); };
async function mount() { render();const cleanup = state.effect!();await settle();return cleanup; }
beforeEach(() => {
  state.values = [];state.refs = [];vi.resetAllMocks();
  vi.mocked(api.catalog).mockResolvedValue({ models: [{ reference: 'qa', name: 'QA' }], skills: [] });
  vi.mocked(api.list).mockResolvedValue([]);vi.mocked(api.create).mockResolvedValue(session);vi.mocked(api.get).mockResolvedValue(session);
});
it("首条消息创建会话并进入真实流式对话，快速连点不会重复创建", async () => {
  await mount();render().setModelId('qa');render().setInput('创建翻译助手');
  vi.mocked(api.turn).mockImplementation(async (_session, _model, _message, _turnId, _signal, emit) => {
    emit({ type: 'text', delta: '已设计' });emit({ type: 'session', session: { ...session, revision: 1 } });
  });
  const hook = render();await Promise.all([hook.send(), hook.send()]);
  expect(api.create).toHaveBeenCalledOnce();expect(api.turn).toHaveBeenCalledOnce();
  expect(render().session?.revision).toBe(1);expect(render().input).toBe('');
});
it("停止和失败保留输入，不将半轮方案保存为完成历史", async () => {
  await mount();await render().select('s1');render().setInput('只改名称');
  vi.mocked(api.turn).mockImplementation(async (_session, _model, _message, _turnId, signal, emit) => {
    emit({ type: 'text', delta: '尚未完成' });await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted','AbortError')), { once: true }));
  });
  const pending = render().send();await settle();render().stop();await pending;
  expect(render().input).toBe('只改名称');expect(render().reply).toBe('');expect(render().session).toEqual(session);expect(render().error).toContain('已停止');
});
it("手工方案未保存时阻止对话覆盖，保存后按最新 revision 应用到卡片", async () => {
  await mount();await render().select('s1');render().setPlan({ ...plan, name: '手工名称' });render().setInput('只改偏好');
  await render().send();expect(api.turn).not.toHaveBeenCalled();
  vi.mocked(api.plan).mockResolvedValue({ ...session, plan: { ...plan, name: '手工名称' }, revision: 1 });
  vi.mocked(api.apply).mockResolvedValue({ ...session, revision: 2, agentRevision: 0 });
  await render().apply();expect(api.apply).toHaveBeenCalledWith(expect.objectContaining({ revision: 1 }));
});
it("关闭窗口中止请求，重开后可读取已保存会话", async () => {
  const close = await mount();await render().select('s1');render().setInput('调整');
  let signal: AbortSignal | undefined;
  vi.mocked(api.turn).mockImplementation(async (_s,_m,_i,_t,provided) => { signal=provided;await new Promise((_resolve,reject)=>provided.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true})); });
  const pending=render().send();await settle();close();await pending;expect(signal?.aborted).toBe(true);expect(api.get).toHaveBeenCalledWith('s1');
});

it("无效手工编辑可以显式撤销，不被困在无法保存或关闭的窗口", async () => {
  await mount();await render().select('s1');render().setPlan({ ...plan, name: '' });
  expect(render().dirty).toBe(true);
  render().discard();
  expect(render().dirty).toBe(false);expect(render().plan).toEqual(plan);
  expect(api.plan).not.toHaveBeenCalled();
});

it("保存卡片后等待父级刷新，完成前不能开始跳转或第二次保存", async () => {
  await mount();await render().select('s1');
  let finish!: () => void;
  const refreshed = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const current = () => { state.cursor=0;state.refCursor=0;return useAgentBuilder(undefined,refreshed); };
  vi.mocked(api.apply).mockResolvedValue({ ...session, revision: 1, agentRevision: 0 });
  const pending=current().apply();await settle();
  expect(refreshed).toHaveBeenCalledOnce();expect(current().busy).toBe(true);
  await current().apply();expect(api.apply).toHaveBeenCalledOnce();
  finish();await pending;expect(current().busy).toBe(false);
});

it("调整已有卡片时无需启动模型或创建会话就展示已保存配置", async () => {
  vi.mocked(fetchAgents).mockResolvedValue([{ ...defaultAgentProfileInput, id: "existing", name: "当前译者", systemPrompt: "忠实翻译", description: "已有说明", configuration: { modelId: "qa", allowedToolIds: [], outputSchema: { type: "object", properties: { text: { type: "string" } } } }, createdAt: 1, updatedAt: 1 }]);
  const current=() => { state.cursor=0;state.refCursor=0;return useAgentBuilder("existing"); };
  current();state.effect!();await settle();
  expect(current().baseline).toMatchObject({ name: "当前译者", systemPrompt: "忠实翻译", modelId: "qa" });
  expect(current().session).toBeNull();expect(api.create).not.toHaveBeenCalled();expect(api.turn).not.toHaveBeenCalled();
});
