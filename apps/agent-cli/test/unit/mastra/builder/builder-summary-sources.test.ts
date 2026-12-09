import { expect, it } from "vitest";
import { summarySources } from "../../../../src/mastra/context/summary-sources.js";
it("摘要通过原文片段 ID 回填引文，保持角色、来源和顺序，不接受自造或越角色引用", () => {
  const text = "翻译保留 Orbit 和数字。".repeat(30);
  const sources = summarySources(undefined, [{ id: "u", role: "user", content: text, at: 1 }, { id: "a", role: "assistant", content: "请确认前缀？", at: 2 }]);
  const fact = sources.resolveConstraints(["c0"])[0]!;
  expect(fact.sourceMessageId).toBe("u"); expect(text.includes(fact.text)).toBe(true); expect(fact.text.length).toBeLessThanOrEqual(160);
  expect(sources.resolveQuestions(["q0"])).toEqual([{ text: "请确认前缀？", sourceMessageId: "a" }]);
  for (const ids of [["q0"], ["invented"], ["c0", "c0"]]) expect(() => sources.resolveConstraints(ids)).toThrow();
  expect(sources.input.messages[0]!.passages.map(item => item.text).join("")).toBe(text);
});
it("旧记忆的原文引用可保留，模型无法改写来源和内容；输入对象不被修改", () => {
  const previous = { revision: 1, basedOnSessionRevision: 1, coveredThroughMessageId: "old-a", summary: "摘要", confirmedConstraints: [{ text: "保留术语", sourceMessageId: "old-u" }], openQuestions: [] };
  const sources = summarySources(previous, [{ id: "new", role: "user", content: "只改前缀", at: 3 }]);
  expect(sources.resolveConstraints(["c0", "c1"])).toEqual([{ text: "保留术语", sourceMessageId: "old-u" }, { text: "只改前缀", sourceMessageId: "new" }]);
  expect(previous.confirmedConstraints).toHaveLength(1);
});
