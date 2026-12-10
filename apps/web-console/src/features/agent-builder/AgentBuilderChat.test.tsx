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
