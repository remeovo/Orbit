import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelProviderSelect } from "./ModelProviderSelect";

const hooks = vi.hoisted(() => ({ query: "", direct: true }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return { ...react, useState: (initial: unknown) => hooks.direct ? [hooks.query, (query: string) => { hooks.query = query; }] : react.useState(initial) };
});
function renderProvider(props: Parameters<typeof ModelProviderSelect>[0]) {
  let element: ReturnType<typeof ModelProviderSelect>;
  function Capture() { element = ModelProviderSelect(props); return null; }
  renderToStaticMarkup(<Capture />);
  return element!;
}
function renderMarkup(element: ReturnType<typeof ModelProviderSelect>) {
  hooks.direct = false;
  try { return renderToStaticMarkup(element); }
  finally { hooks.direct = true; }
}
const providers = [
  { id: "anthropic", name: "Anthropic", requiresBaseUrl: false },
  { id: "deepseek", name: "DeepSeek", requiresBaseUrl: false },
  { id: "new-provider", name: "New Provider", requiresBaseUrl: false },
  { id: "netlify", name: "Netlify", requiresBaseUrl: false, unavailableReason: "需要专用 Gateway" },
  { id: "openai-compatible", name: "其他服务 · OpenAI 兼容", requiresBaseUrl: true },
];
const props = { providers, value: "", onChange: vi.fn(), loading: false, error: "", onRetry: vi.fn() };
function find(element: any, key: string, value: string): any {
  if (!element || typeof element !== "object") return;
  if (element.props?.[key] === value) return element;
  for (const child of [element.props?.children].flat(Infinity)) {
    const found = find(child, key, value);
    if (found) return found;
  }
}
beforeEach(() => { hooks.query = ""; vi.clearAllMocks(); });

it("动态展示新增供应商，兼容项保持最后，未装配 Gateway 明确禁用", () => {
  const element = renderProvider(props);
  expect(find(element, "value", "new-provider")).toBeDefined();
  expect(find(element, "value", "netlify").props.disabled).toBe(true);
  const html = renderMarkup(element);
  expect(html).toContain("暂不可用");
  expect(find(element, "id", "connection-format").props.children[2].at(-1).props.value).toBe("openai-compatible");
});

it("名称和 ID 均可忽略大小写搜索，搜索保留已有选择，不调用配置修改", () => {
  find(renderProvider(props), "id", "connection-provider-search").props.onChange("  DeEpSeEk ");
  const element = renderProvider({ ...props, value: "anthropic" });
  expect(find(element, "value", "deepseek")).toBeDefined();
  expect(find(element, "value", "anthropic")).toBeDefined();
  expect(find(element, "value", "new-provider")).toBeUndefined();
  expect(find(element, "value", "openai-compatible")).toBeDefined();
  expect(props.onChange).not.toHaveBeenCalled();
  find(element, "id", "connection-format").props.onValueChange("deepseek");
  expect(props.onChange).toHaveBeenCalledWith("deepseek");
});

it("无搜索结果时提供明确提示和通用兼容入口，旧配置不会丢失", () => {
  hooks.query = "not-listed";
  const element = renderProvider({ ...props, value: "legacy-provider" });
  const html = renderMarkup(element);
  expect(html).toContain("没有匹配的供应商");
  expect(html).toContain("legacy-provider（原配置）");
  expect(html).toContain("原连接仍保留");
  expect(find(element, "value", "openai-compatible")).toBeDefined();
  expect(find(element, "id", "connection-format").props.value).toBe("legacy-provider");
});

it("目录失败时可重试，失败和加载期间禁止改变供应商", () => {
  const element = renderProvider({ ...props, error: "offline", providers: [] });
  expect(find(element, "id", "connection-format").props.disabled).toBe(true);
  find(element, "children", "重新加载供应商").props.onClick();
  expect(props.onRetry).toHaveBeenCalledOnce();
  expect(renderMarkup(element)).toContain("供应商目录加载失败");
  expect(find(renderProvider({ ...props, loading: true }), "id", "connection-format").props.disabled).toBe(true);
});
