import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { EvaluationInput } from "@orbit/runtime-contracts";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
import { EvaluationRepository } from "../../../src/evaluations/evaluation-repository.js";

it("keeps one reserved case active and cancels queued cases across reopen", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-evaluation-repository-"));
  let database = new WorkflowDatabase({ workflowDataRoot: root });
  try {
    const input: EvaluationInput = { name: "评测", target: { kind: "agent", id: "agent", baseline: "v1", candidate: "v2" },
      dataset: { name: "固定样例", cases: [{ name: "样例", inputs: {}, assertions: [{ kind: "equals", path: [], expected: {} }] }] } };
    let queue = new EvaluationRepository(database);
    const arms = [{ key: "baseline", versionId: "v1", version: 1, contentHash: "a" }, { key: "candidate", versionId: "v2", version: 2, contentHash: "b" }] as const;
    queue.create("experiment", input, "dataset-hash", [...arms]);
    const [first, second] = queue.get("experiment").results;
    expect(queue.claim(first!.runId, Date.now())).toBe(true);
    expect(queue.claim(second!.runId, Date.now())).toBe(false);
    queue.requestCancel("experiment");
    database.onModuleDestroy();
    database = new WorkflowDatabase({ workflowDataRoot: root });
    queue = new EvaluationRepository(database);
    expect(queue.next()).toMatchObject({ run_id: first!.runId, status: "running", cancel_requested: 1 });
    expect(queue.get("experiment").results.map(task => task.status)).toEqual(["running", "cancelled"]);
    queue.finish(first!.runId, "cancelled", {});
    expect(queue.next()).toBeUndefined();
    expect(queue.get("experiment").completed).toBe(2);
    // 同一毫秒写入多个记录仍应可逐页打开，包括最早的报告。
    for (let index = 0; index < 21; index++) {
      const id = `prior-${String(index).padStart(2, "0")}`;
      queue.create(id, input, "dataset-hash", [...arms]);
      queue.requestCancel(id);
    }
    database.database.prepare("update evaluation_experiments set created_at = 1").run();
    const firstPage = queue.history();
    expect(firstPage.items).toHaveLength(20);
    expect(firstPage.nextCursor).toBe(firstPage.items.at(-1)?.id);
    const secondPage = queue.history(firstPage.nextCursor);
    expect(secondPage.items.map(item => item.id)).toEqual(["prior-00", "experiment"]);
    expect(secondPage.nextCursor).toBeUndefined();
    expect(queue.get(secondPage.items[1]!.id).results.map(result => result.runId)).toEqual([first!.runId, second!.runId]);
  } finally {
    database.onModuleDestroy();
    await rm(root, { recursive: true, force: true });
  }
});
