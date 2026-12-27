import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { createClient } from "@libsql/client";
import { TABLE_WORKFLOW_SNAPSHOT } from "@mastra/core/storage";
import { join } from "node:path";
import { resolveMastraRuntimePaths } from "../../src/mastra/storage/paths.js";
import { expect, it, vi } from "vitest";
import { shipmentAudit, shipmentText, shipmentTranslation, startContractRecoveryFixture } from "../fixtures/workflow-crash-recovery.js";

it("主对话启动的出货翻译在重启后只重试审校，保留原译文、运行和尝试记录", async () => {
  const qa = await startContractRecoveryFixture({ shipment: true });
  try {
    const wait = { interval: 100, timeout: 10_000 };
    const session = await qa.api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "driver" });
    const sessionPath = `/api/workbench/sessions/${session.id}`;
    await qa.api(`${sessionPath}/messages`, { turnId: crypto.randomUUID(), revision: session.revision,
      message: `请并行翻译出货通知和核对数量，再汇总。${shipmentText}` });
    const id = await vi.waitFor(async () => {
      const session = await qa.api<WorkbenchSessionView>(sessionPath);
      const run = session.resources.find(item => item.type === "run");
      expect(run).toBeDefined();
      return run!.id;
    }, wait);
    const path = `/api/workflow-runs/${id}`;
    const read = () => qa.api<WorkflowRunSnapshot>(path);
    const first = await vi.waitFor(async () => {
      const run = await read();
      expect(run.status, JSON.stringify(run.output)).toBe("waiting");
      return run;
    }, wait);
    expect(first).toMatchObject({ waiting: { nodeId: "parallel", recovery: { id: expect.any(String), kind: "failed-branches", branchIds: ["audit"] } },
      output: { branches: { translation: { status: "succeeded", output: { result: { text: shipmentTranslation } } }, audit: { status: "failed" } } } });
    await qa.restartAgent();
    expect(await read()).toMatchObject({ id, waiting: first.waiting, output: first.output });
    qa.fault.failAudit = false;
    const recoveryId = first.waiting!.recovery!.id;
    await Promise.all([qa.api(`${path}/recover`, { recoveryId }), qa.api(`${path}/recover`, { recoveryId })]);
    const completed = await vi.waitFor(async () => {
      const run = await read();
      expect(run.status, JSON.stringify(run.error)).toBe("succeeded");
      return run;
    }, wait);
    expect(completed).toMatchObject({ id, nativeRunId: first.nativeRunId, output: { branches: {
      translation: (first.output!.branches as Record<string, unknown>).translation,
      audit: { status: "succeeded", output: { result: { text: shipmentAudit } } },
    } } });
    expect(completed.nodeRuns.extract).toEqual(first.nodeRuns.extract);
    expect(completed.nodeRuns.merge?.output?.result).toEqual(completed.output?.branches);
    expect(completed.nodeRuns.analyze).toMatchObject({ status: "succeeded", attempt: 2 });
    expect(Object.values(completed.childRuns ?? {}).filter(child => child.parentNodeId === "analyze").map(child => child.status).sort()).toEqual(["failed", "succeeded"]);
    expect(qa.requests.filter(item => item.body.model === "extract")).toHaveLength(1);
    expect(qa.requests.filter(item => item.body.model === "analyze")).toHaveLength(2);
    expect(await qa.api(`${path}/recover`, { recoveryId })).toMatchObject({ id, status: "succeeded" });
  } finally { await qa.close(); }
}, 40_000);


it("重试再次失败时更换令牌，检查点缺失时不分发任何分支", async () => {
  const qa = await startContractRecoveryFixture({ shipment: true });
  try {
    const run = await qa.api<WorkflowRunSnapshot>("/api/workflow-runs", { mode: "draft", workflowId: qa.draft.id, inputs: { text: shipmentText } });
    const path = `/api/workflow-runs/${run.id}`;
    const wait = { interval: 100, timeout: 10_000 };
    const waiting = (previousId?: string) => vi.waitFor(async () => {
      const snapshot = await qa.api<WorkflowRunSnapshot>(path);
      expect(snapshot.status).toBe("waiting");
      const recovery = snapshot.waiting!.recovery!;
      expect(recovery).toMatchObject({ kind: "failed-branches", branchIds: ["audit"] });
      expect(recovery.id).not.toBe(previousId);
      return recovery.id;
    }, wait);
    const firstId = await waiting();
    await qa.api(`${path}/recover`, { recoveryId: firstId });
    const secondId = await waiting(firstId);
    expect(await qa.api(`${path}/recover`, { recoveryId: firstId })).toMatchObject({ status: "waiting", waiting: { recovery: { id: secondId } } });
    const db = createClient({ url: resolveMastraRuntimePaths(join(qa.root, "agent")).databaseUrl });
    try { await db.execute(`delete from ${TABLE_WORKFLOW_SNAPSHOT} where run_id = ?`, [run.nativeRunId!]); }
    finally { db.close(); }
    await expect(qa.api(`${path}/recover`, { recoveryId: secondId })).rejects.toThrow(/409 .*并行检查点缺失/);
    expect(qa.requests.filter(item => item.body.model === "extract")).toHaveLength(1);
    expect(qa.requests.filter(item => item.body.model === "analyze")).toHaveLength(2);
    await expect(qa.api(`${path}/cancel`, {})).resolves.toMatchObject({ status: "cancelled" });
  } finally { await qa.close(); }
}, 35_000);
