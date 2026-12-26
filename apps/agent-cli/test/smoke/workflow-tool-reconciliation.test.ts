import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot, WorkflowVersion } from "@orbit/workflow-core";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { contractText, startContractRecoveryFixture } from "../fixtures/workflow-crash-recovery.js";

const wait = { interval: 100, timeout: 12_000 };
const code = "WORKFLOW_TOOL_RECONCILIATION_REQUIRED";

it("合同归档已写入但回执未返回时，重启标记待核对并拒绝按原运行复跑", async () => {
  const qa = await startContractRecoveryFixture({ holdTool: "write_file" });
  try {
    const { api, draft } = qa;
    const entry = "write_file:contract-30-days.txt\n";
    const readLedger = () => readFile(qa.ledger, "utf8");
    const session = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "driver" });
    const sessionPath = `/api/workbench/sessions/${session.id}`;
    const turnId = crypto.randomUUID();
    await api(`${sessionPath}/messages`, { turnId, revision: session.revision, message: `帮我归档这份合同。${contractText}` });
    const view = await vi.waitFor(async () => {
      const current = await api<WorkbenchSessionView>(sessionPath);
      expect(current.turns.find(turn => turn.id === turnId)?.status).toBe("succeeded");
      return current;
    }, wait);
    const draftRunId = view.resources.find(item => item.type === "run")!.id;
    await vi.waitFor(async () => expect(await readLedger()).toBe(entry), wait);
    const draftPath = `/api/workflow-runs/${draftRunId}`;
    expect(await api(draftPath)).toMatchObject({ status: "running" });
    await qa.restartAgent();
    await expect(api(draftPath)).resolves.toMatchObject({ id: draftRunId, status: "failed",
      error: { code, nodeId: "ledger", details: { toolId: "write_file" } } });
    await expect(api(`${draftPath}/recover`, { recoveryId: crypto.randomUUID() })).rejects.toThrow(/409/);
    const replayId = crypto.randomUUID();
    await api(`${sessionPath}/messages`, { turnId: replayId, revision: view.revision, message: "按原输入复跑归档", replayWorkflowRun: draftRunId });
    await vi.waitFor(async () => {
      const current = await api<WorkbenchSessionView>(sessionPath);
      expect(current.turns.find(turn => turn.id === replayId)).toMatchObject({ status: "failed", error: { code: "WORKBENCH_RECONCILIATION_REQUIRED" } });
      expect(current.resources.filter(item => item.type === "run").map(item => item.id)).toEqual([draftRunId]);
    }, wait);
    expect(await readLedger()).toBe(entry);

    const version = await api<WorkflowVersion>(`/api/workflows/${draft.id}/publish`, { expectedRevision: draft.revision });
    const production = await api<WorkflowRunSnapshot>("/api/workflow-runs", {
      workflowId: draft.id, mode: "production", versionId: version.id, inputs: { text: contractText },
    });
    const productionPath = `/api/workflow-runs/${production.id}`;
    await vi.waitFor(async () => expect(await readLedger()).toBe(entry.repeat(2)), wait);
    await qa.restartAgent();
    await expect(api(productionPath)).resolves.toMatchObject({ id: production.id, status: "failed", error: { code } });
    await expect(api(`${productionPath}/retry`, { requestId: crypto.randomUUID() })).rejects.toThrow(`409 ${code}`);
    await qa.restartAgent();
    await expect(api(productionPath)).resolves.toMatchObject({ status: "failed", error: { code } });
    expect(await readLedger()).toBe(entry.repeat(2));
  } finally { await qa.close(); }
}, 60_000);

it("只读工具中断保留普通中断状态及发布版重跑入口", async () => {
  const qa = await startContractRecoveryFixture({ holdTool: "read_file" });
  try {
    const { api, draft } = qa;
    const version = await api<WorkflowVersion>(`/api/workflows/${draft.id}/publish`, { expectedRevision: draft.revision });
    const run = await api<WorkflowRunSnapshot>("/api/workflow-runs", {
      workflowId: draft.id, mode: "production", versionId: version.id, inputs: { text: contractText },
    });
    const entry = "read_file:contract-30-days.txt\n";
    await vi.waitFor(async () => expect(await readFile(qa.ledger, "utf8")).toBe(entry), wait);
    const path = `/api/workflow-runs/${run.id}`;
    await qa.restartAgent();
    await expect(api(path)).resolves.toMatchObject({ status: "failed", error: { code: "WORKFLOW_RUN_INTERRUPTED" } });
    const retried = await api<WorkflowRunSnapshot>(`${path}/retry`, { requestId: crypto.randomUUID() });
    expect(retried.id).not.toBe(run.id);
    await vi.waitFor(async () => expect(await readFile(qa.ledger, "utf8")).toBe(entry.repeat(2)), wait);
  } finally { await qa.close(); }
}, 45_000);
