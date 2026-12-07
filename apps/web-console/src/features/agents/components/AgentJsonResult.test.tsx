import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AgentJsonResult } from "./AgentJsonResult";

it("默认文本契约直接阅读和复制文本，复杂对象保留结构", () => {
  const text = renderToStaticMarkup(<AgentJsonResult value={{ text: "一段译文\n第二行" }} />);
  expect(text).toContain("复制文本");expect(text).toContain('class="agent-text-result"');
  expect(text).toContain("原始 JSON");expect(text).not.toContain("对象 ·");
  const structured=renderToStaticMarkup(<AgentJsonResult value={{ score: 2, notes: ["a"] }} />);
  expect(structured).toContain("复制 JSON");expect(structured).toContain("对象 ·");
});
