import { expect } from "vitest";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { batchDocument, expectedBatch } from "./collaboration-batch-review.js";

/** 验证附件格式边界和有歧义的输入在审校前停止。 */
export async function verifyIndexedInputFormats(runReview: (text: string) => Promise<WorkflowRunSnapshot>) {
  const reference = "均未定稿。附注引用 [WH-10]，保留与原文相同的编号。";
  const crlf = batchDocument.replace("均未定稿。", reference).replaceAll("\n", "\r\n");
  expect(await runReview(crlf)).toMatchObject({ status: "succeeded", output: {
    report: { text: expectedBatch.replace("均未定稿。", reference) },
  } });
  const cases = [
    [batchDocument + "\n\n[WH-10] 同一个编号再次出现。", "编号重复：WH-10"],
    [batchDocument.replace(/\[WH-10\] .+/, "[WH-10] "), "条款格式不明确"],
    [batchDocument.replace("均未定稿。", "均未定稿。\n须保留运营签字。"), "续行需先人工整理：WH-10"],
    [batchDocument.replace(/(\[WH-10\] .+)/, "```text\n$1\n```"), "代码围栏或特殊换行需先人工整理"],
    [batchDocument.replace("[WH-08]", "[WH-80]"), "缺少目标条款：WH-08"],
  ] as const;
  for (const [text, reason] of cases) {
    const run = await runReview(text);
    expect(run).toMatchObject({ status: "failed", nodeRuns: {
      decompose: { status: "failed", error: { message: expect.stringContaining(reason) } },
      "review-all": { attempt: 0 }, summarize: { attempt: 0 },
    } });
    expect(Object.keys(run.childRuns ?? {})).toHaveLength(0);
    expect(run.output).toBeUndefined();
  }
}
