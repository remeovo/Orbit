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

it("合同归档成功后报告失败，重启后只重试报告，并将原归档回执传给报告", async () => {
  const qa = await startContractRecoveryFixture({ archiveThenReport: true });
  try {
    const { api, draft } = qa;
    const session = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "driver" });
    const sessionPath = `/api/workbench/sessions/${session.id}`;
    const turnId = crypto.randomUUID();
    await api(`${sessionPath}/messages`, { turnId, revision: session.revision,
      message: `归档这份合同并生成报告。${contractText}` });
    const view = await vi.waitFor(async () => {
      const current = await api<WorkbenchSessionView>(sessionPath);
      expect(current.turns.find(turn => turn.id === turnId)?.status).toBe("succeeded");
      expect(current.resources.some(item => item.type === "run")).toBe(true);
      return current;
    }, wait);
    const id = view.resources.find(item => item.type === "run")!.id;
    const path = `/api/workflow-runs/${id}`;
    const read = () => api<WorkflowRunSnapshot>(path);
    const readLedger = () => readFile(qa.ledger, "utf8");
    const entry = "write_file:contract-30-days.txt\n";
    const awaiting = await vi.waitFor(async () => {
      const state = await read();
      expect(state).toMatchObject({ status: "waiting", waiting: { nodeId: "report", recovery: { id: expect.any(String), kind: "failed-step" } },
        nodeRuns: { ledger: { status: "succeeded", output: { result: { receipt: "ARCHIVE-30" } } }, report: { status: "failed", attempt: 1 } } });
      return state;
    }, wait);
    expect(await readLedger()).toBe(entry);
    await qa.restartAgent();
    expect(await read()).toMatchObject({ waiting: awaiting.waiting });
    const replayId = crypto.randomUUID();
    await api(`${sessionPath}/messages`, { turnId: replayId, revision: view.revision, message: "按原输入复跑归档", replayWorkflowRun: id });
    await vi.waitFor(async () => {
      const current = await api<WorkbenchSessionView>(sessionPath);
      expect(current.turns.find(turn => turn.id === replayId)).toMatchObject({ status: "failed", error: { code: "WORKBENCH_CONFLICT", message: "请从原运行的检查点继续。" } });
    }, wait);
    expect(await readLedger()).toBe(entry);
    const firstId = awaiting.waiting!.recovery!.id;
    await Promise.all([api(`${path}/recover`, { recoveryId: firstId }), api(`${path}/recover`, { recoveryId: firstId })]);
    const retry = await vi.waitFor(async () => {
      const state = await read();
      expect(state).toMatchObject({ status: "waiting", nodeRuns: { report: { status: "failed", attempt: 2 } } });
      expect(state.waiting?.recovery?.id).not.toBe(firstId);
      return state;
    }, wait);
    expect(await api(`${path}/recover`, { recoveryId: firstId })).toMatchObject({ status: "waiting", waiting: retry.waiting });
    expect(await readLedger()).toBe(entry);
    qa.fault.failReport = false;
    const recoveryId = retry.waiting!.recovery!.id;
    await Promise.all([api(`${path}/recover`, { recoveryId }), api(`${path}/recover`, { recoveryId })]);
    const finished = await vi.waitFor(async () => {
      const state = await read();
      expect(state.status, JSON.stringify(state.error)).toBe("succeeded");
      return state;
    }, wait);
    expect(finished).toMatchObject({ id, nativeRunId: awaiting.nativeRunId, output: { result: { text: expect.stringContaining("报告") } },
      nodeRuns: { ledger: { status: "succeeded", attempt: 1 }, report: { status: "succeeded", attempt: 3 } } });
    expect(Object.values(finished.childRuns ?? {}).filter(child => child.parentNodeId === "report").map(child => child.status).sort())
      .toEqual(["failed", "failed", "succeeded"]);
    const reports = qa.requests.filter(request => request.body.model === "report");
    expect(reports).toHaveLength(3);
    for (const request of reports) expect(JSON.stringify(request.body.messages)).toContain("ARCHIVE-30");
    expect(await readLedger()).toBe(entry);
  } finally { await qa.close(); }
}, 55_000);

it("发布版在失败点之后还有工具写入时拒绝恢复和整条复跑", async () => {
  const qa = await startContractRecoveryFixture({ archiveThenReport: true });
  try {
    const { api, draft } = qa;
    const writer = draft.nodes.find(node => node.id === "ledger")!;
    const modified = await api<typeof draft>(`/api/workflows/${draft.id}`, { expectedRevision: draft.revision, draft: {
      ...draft,
      nodes: [...draft.nodes, { ...writer, id: "send", label: "再次写入" }],
      edges: [...draft.edges.filter(edge => edge.target.nodeId !== "end"),
        { id: "report-send", source: { nodeId: "report", portId: "result" }, target: { nodeId: "send", portId: "in" } },
        { id: "send-end", source: { nodeId: "send", portId: "result" }, target: { nodeId: "end", portId: "in" } }],
    } }, "PUT");
    const version = await api<WorkflowVersion>(`/api/workflows/${draft.id}/publish`, { expectedRevision: modified.revision });
    const original = await api<WorkflowRunSnapshot>("/api/workflow-runs", {
      workflowId: draft.id, mode: "production", versionId: version.id, inputs: { text: contractText },
    });
    const path = `/api/workflow-runs/${original.id}`;
    await vi.waitFor(async () => expect(await api(path)).toMatchObject({ status: "failed", error: { details: { confirmedToolWrite: true } } }), wait);
    await qa.restartAgent();
    await expect(api(`${path}/recover`, { recoveryId: crypto.randomUUID() })).rejects.toThrow(/409/);
    await expect(api(`${path}/retry`, { requestId: crypto.randomUUID() })).rejects.toThrow(/409 .*原运行已有成功的工具写入/);
    expect(await readFile(qa.ledger, "utf8")).toBe("write_file:contract-30-days.txt\n");
  } finally { await qa.close(); }
}, 45_000);
