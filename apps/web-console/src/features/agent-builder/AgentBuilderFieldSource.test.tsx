import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AgentBuilderFieldSource } from "./AgentBuilderFieldSource";
it("未知与旧来源不补造用户确认，未保存编辑不能显示旧 AI 标签", () => {
  expect(renderToStaticMarkup(<AgentBuilderFieldSource />)).toContain("来源未记录");
  expect(renderToStaticMarkup(<AgentBuilderFieldSource hasValue={false} />)).toBe("");
  expect(renderToStaticMarkup(<AgentBuilderFieldSource source={{ kind: "existing", revision: 0, at: 1 }} />)).toContain("已有卡片");
  expect(renderToStaticMarkup(<AgentBuilderFieldSource source={{ kind: "manual", revision: 2, at: 2 }} />)).toContain("人工修改");
  const unsaved = renderToStaticMarkup(<AgentBuilderFieldSource unsaved source={{ kind: "ai", revision: 1, at: 1, turnId: "t1" }} />);
  expect(unsaved).toContain("人工修改 · 未保存"); expect(unsaved).not.toContain("AI 建议");
});
it("AI 引用展示原文与回跳入口，明确不代表人工确认，危险 HTML 只作文本", () => {
  const ai = { kind: "ai" as const, revision: 1, at: 1, turnId: "t1" };
  expect(renderToStaticMarkup(<AgentBuilderFieldSource source={ai} />)).toContain("AI 建议");
  const html = renderToStaticMarkup(<AgentBuilderFieldSource source={{ ...ai, requirement: { messageId: "t1", quote: '<script>alert(1)</script>' } }} />);
  expect(html).toContain("引用用户要求 · AI 整理"); expect(html).toContain("引用不代表用户确认");
  expect(html).toContain('href="#ab-message-t1"'); expect(html).not.toContain("<script>");
});
