import { createClient } from "@libsql/client";
import { TABLE_WORKFLOW_SNAPSHOT } from "@mastra/core/storage";
import { builtinNodeRegistry, type WorkflowDraft, type WorkflowRunSnapshot, type WorkflowVersion } from "@orbit/workflow-core";
import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { resolveMastraRuntimePaths } from "../../src/mastra/storage/paths.js";
import { contractReport, contractText, startContractRecoveryFixture } from "../fixtures/workflow-crash-recovery.js";

it("从合同审查主对话恢复原运行，连续崩溃只重试活动节点，缺快照时拒绝", async () => {
  const qa = await startContractRecoveryFixture();
  try {
    const { api, draft } = qa;
    const session = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "driver" });
    await api(`/api/workbench/sessions/${session.id}/messages`, { turnId: crypto.randomUUID(), revision: session.revision,
      message: `用「${draft.name}」拆解这份合同的条款、审查风险并生成报告。原文：${contractText}` });
    const wait = { interval: 100, timeout: 12_000 };
    const runId = await vi.waitFor(async () => {
      const view = await api<WorkbenchSessionView>(`/api/workbench/sessions/${session.id}`);
      const resource = view.resources.find(item => item.type === "run");
      expect(resource, JSON.stringify(view.operations.map(({ tool, status, error }) => ({ tool, status, error })))).toBeDefined();
      return resource!.id;
    }, wait);
    const providerCalls = () => qa.requests.filter(request => request.body.model !== "driver").map(request => request.body.model);
    const atAnalyze = (count: number) => vi.waitFor(() => expect(providerCalls().filter(role => role === "analyze")).toHaveLength(count), wait);
    const path = `/api/workflow-runs/${runId}`;
    const read = () => api<WorkflowRunSnapshot>(path);
    await atAnalyze(1);
    await qa.restartAgent();
    const first = await read();
    expect(first).toMatchObject({ id: runId, status: "waiting", waiting: { nodeId: "analyze", recovery: { id: expect.any(String) } },
      nodeRuns: { extract: { status: "succeeded" } } });
    const recoveryId = first.waiting!.recovery!.id;
    await expect(fetch(`${qa.baseUrl}${path}/recover`, { method: "POST", headers: { Origin: "https://example.net", "Content-Type": "application/json" },
      body: JSON.stringify({ recoveryId }) })).resolves.toMatchObject({ status: 403 });
    await Promise.all([1, 2].map(async () => expect(await api(`${path}/recover`, { recoveryId })).toMatchObject({ id: runId, status: "running" })));
    await atAnalyze(2);
    await qa.restartAgent();
    const second = await read();
    expect(second).toMatchObject({ id: runId, nativeRunId: first.nativeRunId, status: "waiting", waiting: { nodeId: "analyze" } });
    const nextId = second.waiting!.recovery!.id;
    expect(nextId).not.toBe(recoveryId);
    await expect(api(`${path}/recover`, { recoveryId })).resolves.toMatchObject({ id: runId, status: "waiting" });
    expect(providerCalls()).toEqual(["extract", "analyze", "analyze"]);
    qa.fault.holdAnalysis = false;
    await api(`${path}/recover`, { recoveryId: nextId });
    const finished = await vi.waitFor(async () => {
      const run = await read();
      expect(run.status, JSON.stringify(run.error)).toBe("succeeded");
      return run;
    }, wait);
    expect(finished).toMatchObject({ id: runId, nativeRunId: first.nativeRunId, output: { result: { text: contractReport } },
      nodeRuns: { analyze: { attempt: 3, status: "succeeded" } } });
    expect(Object.values(finished.childRuns ?? {}).filter(child => child.parentNodeId === "analyze").map(child => child.status).sort())
      .toEqual(["failed", "failed", "succeeded"]);
    expect(providerCalls()).toEqual(["extract", "analyze", "analyze", "analyze", "report"]);
    expect(JSON.stringify(qa.requests.find(request => request.body.model === "analyze")!.body.messages)).toContain("条款：账期 30 日");
    expect(JSON.stringify(qa.requests.find(request => request.body.model === "report")!.body.messages)).toContain("风险：账期 30 日，需复核");

    qa.fault.holdAnalysis = true;
    const published = await api<WorkflowVersion>(`/api/workflows/${draft.id}/publish`, { expectedRevision: draft.revision });
    const missing = await api<WorkflowRunSnapshot>("/api/workflow-runs", {
      workflowId: draft.id, mode: "production", versionId: published.id, inputs: { text: contractText },
    });
    await atAnalyze(4);
    await qa.restartAgent();
    const missingPath = `/api/workflow-runs/${missing.id}`;
    const paused = await api<WorkflowRunSnapshot>(missingPath);
    expect(paused).toMatchObject({ id: missing.id, versionId: published.id, waiting: { recovery: { id: expect.any(String) } } });
    const db = createClient({ url: resolveMastraRuntimePaths(join(qa.root, "agent")).databaseUrl });
    try { await db.execute(`delete from ${TABLE_WORKFLOW_SNAPSHOT} where run_id = ?`, [paused.nativeRunId!]); }
    finally { db.close(); }
    await expect(api(`${missingPath}/recover`, { recoveryId: paused.waiting!.recovery!.id })).rejects.toThrow(/409 .*检查点缺失/);
    await expect(api(`${missingPath}/cancel`, {})).resolves.toMatchObject({ status: "cancelled" });
    expect(providerCalls()).toEqual(["extract", "analyze", "analyze", "analyze", "report", "extract", "analyze"]);

    const approval = builtinNodeRegistry.get("human-approval")!;
    const config = approval.createDefaultConfig();
    const gated = await api<WorkflowDraft>("/api/workflows", { ...draft, id: "contract-review-with-approval", name: "人工放行合同",
      nodes: [...draft.nodes, { kind: "builtin", type: approval.type, version: approval.version, id: "gate", label: "人工放行",
        position: { x: 100, y: 340 }, config, ports: approval.createPorts(config) }],
      edges: [...draft.edges.slice(0, -1),
        { id: "report-gate", source: { nodeId: "report", portId: "result" }, target: { nodeId: "gate", portId: "in" } },
        { id: "gate-end", source: { nodeId: "gate", portId: "approved" }, target: { nodeId: "end", portId: "in" } }],
    });
    const ineligible = await api<WorkflowRunSnapshot>("/api/workflow-runs", { workflowId: gated.id, mode: "draft", inputs: { text: contractText } });
    await atAnalyze(5);
    await qa.restartAgent();
    await expect(api(`/api/workflow-runs/${ineligible.id}`)).resolves.toMatchObject({ status: "failed", error: { code: "WORKFLOW_RUN_INTERRUPTED" } });
    expect(providerCalls().slice(-2)).toEqual(["extract", "analyze"]);
  } finally { await qa.close(); }
}, 60_000);
