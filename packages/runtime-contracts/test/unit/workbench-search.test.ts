import { expect, it } from "vitest";
import { parseWorkbenchSearchInput, rankWorkbenchSearch } from "../../src/workbench-search.js";

it("matches NFKC text and sorts exact, prefix and substring matches before recency", () => {
  const input = parseWorkbenchSearchInput({ query: " Ａbc " });
  const page = rankWorkbenchSearch(input, [
    { kind: "session", id: "1", title: "会议 abc", updatedAt: 10 },
    { kind: "workbench", id: "2", title: "ABC 周报", updatedAt: 5 },
    { kind: "agent", id: "3", title: "abc", updatedAt: 1 },
    { kind: "workflow", id: "4", title: "ＡＢＣ", updatedAt: 2 },
    { kind: "workflow", id: "5", title: "周报", updatedAt: 99 },
  ]);
  expect(page.items.map(hit => hit.id)).toEqual(["4", "3", "2", "1"]);
  expect(page.hasMore).toBe(false);
});

it("rejects invalid filters, targets and whitespace-only queries", () => {
  for (const input of [{ query: "　" }, { query: "x".repeat(121) }, { query: "a", kind: "skill" }, { query: "a", targetId: "1" }]) {
    expect(() => parseWorkbenchSearchInput(input)).toThrow();
  }
});
