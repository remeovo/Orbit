import { expect, it, vi } from "vitest";
import { AgentBuilderChat } from "./AgentBuilderChat";
import type { useAgentBuilder } from "./use-agent-builder";

function find(element: any, predicate: (value: any) => boolean): any {
  if (!element || typeof element !== "object") return;
  if (predicate(element)) return element;
  for (const child of [element.props?.children].flat(Infinity)) { const found = find(child, predicate);if (found) return found; }
}
function setup(extra = {}) {
  const builder = { session: null, input: "翻译助手", busy: false, loading: false, modelId: "qa", dirty: false, pendingMessage: "", reply: "", operations: [], catalog: { models: [{ reference: "qa", name: "测试模型" }], skills: [] }, send: vi.fn(), setInput: vi.fn(), setModelId: vi.fn(), stop: vi.fn(), ...extra } as unknown as ReturnType<typeof useAgentBuilder>;
  return { builder, tree: AgentBuilderChat({ builder }) };
}
it("规划模型与输入同处发送区，未选模型或方案未保存时不能发送", () => {
  const { tree, builder } = setup();
  const input = find(tree, e => e.type?.name === "PromptInput");
  input.props.onModelChange("next");
  expect(builder.setModelId).toHaveBeenCalledWith("next");
  input.props.onSubmit("翻译助手", "next");
  expect(builder.send).toHaveBeenCalledOnce();
  for (const extra of [{ modelId: "" }, { dirty: true }, { loading: true }, { input: " " }]) {
    const props = find(setup(extra).tree, e => e.type?.name === "PromptInput").props;
    expect(Boolean(props.submitDisabled || props.disabled || !props.value.trim())).toBe(true);
  }
});
it("中文输入法组合期间不触发快捷发送，Ctrl/Command Enter 才发送", () => {
  const { tree, builder } = setup();
  const input = find(tree, e => e.type?.name === "PromptInput");
  expect(input.props.submitShortcut).toBe("modifier-enter");
  expect(builder.send).not.toHaveBeenCalled();
});
it("运行时保留停止入口，历史消息与配置操作仍在同一消息中", () => {
  const { tree, builder } = setup({ busy: true });
  expect(find(tree, e => e.props?.type === "submit")).toBeUndefined();
  const input = find(tree, e => e.type?.name === "PromptInput");
  input.props.onStop();
  expect(builder.stop).toHaveBeenCalledOnce();
});
it("新版输入组件保留归档、版本审阅、冲突与模型能力门禁", () => {
  for (const extra of [{ readOnly: true }, { needsProfileReview: true }, { conflict: { id: "other" } }, { modelBlockedReason: "不支持工具" }]) {
    const props = find(setup(extra).tree, e => e.type?.name === "PromptInput").props;
    expect(Boolean(props.submitDisabled || props.disabled)).toBe(true);
  }
  const { tree } = setup({ catalog: { models: [{ reference: "qa", name: "受限模型", capabilities: { tools: "unsupported", configuration: "ready" } }], skills: [] } });
  expect(find(tree, e => e.type?.name === "PromptInput").props.models[0].disabled).toBe(true);
});
it("历史分页、原文定位与已提交来源仍随 BeUI 消息保留", () => {
  const loadOlder = vi.fn();
  const operation = { tool: "update_agent_plan", status: "succeeded", detail: "已更新", fields: ["name"] };
  const sources = { name: { kind: "manual", revision: 1, at: 1 } };
  const { tree } = setup({ loadOlder, session: { id: "s", historyWindow: { nextBeforeId: "old" }, messages: [{ id: "reply", role: "assistant", content: "完成", operations: [operation], planSourcesAfter: sources }] } });
  find(tree, e => e.props?.children === "加载更早的完整对话").props.onClick();
  expect(loadOlder).toHaveBeenCalledOnce();
  expect(find(tree, e => e.props?.id === "ab-message-reply")).toBeDefined();
  const result = find(tree, e => e.type?.name === "AgentBuilderOperations");
  expect(result.props.committed).toBe(true); expect(result.props.sources).toEqual(sources);
});
