import { expect, it } from "vitest";
import { compareEvaluationLines, formatEvaluationJson } from "./evaluation-diff";

it("ignores object key order and distinguishes missing values, null and array order", () => {
  const baseline = formatEvaluationJson({ z: [1, 2], a: null });
  const reordered = formatEvaluationJson({ a: null, z: [1, 2] });
  expect(compareEvaluationLines(baseline, reordered)).toMatchObject({ added: 0, removed: 0 });
  const candidate = formatEvaluationJson({ z: [2, 1] });
  expect(compareEvaluationLines(baseline, candidate)?.rows).toContainEqual({ before: { number: 2, text: '  "a": null,' }, after: undefined, changed: true });
  expect(compareEvaluationLines(baseline, candidate)?.added).toBeGreaterThan(0);
});

it("keeps the original line number on each side across insertions and replacements", () => {
  const result = compareEvaluationLines("shared\nold\nend", "prefix\nshared\nnew\nend");
  expect(result).toEqual({ added: 2, removed: 1, rows: [
    { before: undefined, after: { number: 1, text: "prefix" }, changed: true },
    { before: { number: 1, text: "shared" }, after: { number: 2, text: "shared" }, changed: false },
    { before: { number: 2, text: "old" }, after: { number: 3, text: "new" }, changed: true },
    { before: { number: 3, text: "end" }, after: { number: 4, text: "end" }, changed: false },
  ] });
});
