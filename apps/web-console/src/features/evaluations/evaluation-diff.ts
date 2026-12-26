import { diffLines } from "diff";
import { stableSerialize } from "@orbit/workflow-core";

type DiffLine = { number: number; text: string };
export type EvaluationDiffRow = { before?: DiffLine; after?: DiffLine; changed: boolean };

/** 对象键顺序在差异中无意义，数组顺序仍按发布配置或实际结果保留。 */
export function formatEvaluationJson(value: unknown) {
  return JSON.stringify(JSON.parse(stableSerialize(value)), null, 2);
}

/** 把连续的删除和新增放在同一行，保留两边各自的原始行号。 */
export function compareEvaluationLines(before: string, after: string) {
  const changes = diffLines(before, after, { timeout: 100, maxEditLength: 4_000 });
  if (!changes) return;
  const rows: EvaluationDiffRow[] = [];
  let left = 0;
  let right = 0;
  let added = 0;
  let removed = 0;
  let deletions: DiffLine[] = [];
  let insertions: DiffLine[] = [];
  function flush() {
    const count = Math.max(deletions.length, insertions.length);
    for (let index = 0; index < count; index++) {
      rows.push({ before: deletions[index], after: insertions[index], changed: true });
    }
    deletions = [];
    insertions = [];
  }
  for (const change of changes) {
    if (change.count === 0) continue;
    const lines = change.value.replace(/\n$/, "").split("\n");
    if (change.removed) {
      removed += lines.length;
      deletions.push(...lines.map(text => ({ number: ++left, text })));
    } else if (change.added) {
      added += lines.length;
      insertions.push(...lines.map(text => ({ number: ++right, text })));
    } else {
      flush();
      for (const text of lines) rows.push({ before: { number: ++left, text }, after: { number: ++right, text }, changed: false });
    }
  }
  flush();
  return { added, removed, rows };
}
