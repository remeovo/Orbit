import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { expect, it, vi } from "vitest";
import { contractReport, contractText, startContractRecoveryFixture } from "../fixtures/workflow-crash-recovery.js";

async function submitContract(qa: Awaited<ReturnType<typeof startContractRecoveryFixture>>) {
  const { api } = qa;
  const session = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "driver" });
  const path = `/api/workbench/sessions/${session.id}`;
  await api(`${path}/messages`, { turnId: crypto.randomUUID(), revision: session.revision,
    message: `请提取条款、审查账期风险并生成报告。合同原文：${contractText}` });
  return vi.waitFor(async () => {
    const view = await api<WorkbenchSessionView>(path);
    const run = view.resources.find(item => item.type === "run");
    expect(run).toBeDefined();
    return run!.id;
  }, { interval: 100, timeout: 10_000 });
}

it("从真实合同审查对话遇到限流和服务故障时，保留原运行并手动重试受影响的角色", async () => {
  const qa = await startContractRecoveryFixture({ modelFailure: true });
  try {
    const { api, requests, fault } = qa;
    const calls = () => requests.filter(request => request.body.model !== "driver").map(request => request.body.model);
    fault.analysisStatus = 429;
    fault.analysisRetryAfter = "5";
    const id = await submitContract(qa);
    const wait = { interval: 100, timeout: 12_000 };
    const path = `/api/workflow-runs/${id}`;
    const read = () => api<WorkflowRunSnapshot>(path);
    const recover = (recoveryId: string) => api(`${path}/recover`, { recoveryId });
    const waiting = (reason: string) => vi.waitFor(async () => {
      const run = await read();
      expect(run, JSON.stringify(run.error)).toMatchObject({ id, status: "waiting",
        waiting: { nodeId: "analyze", recovery: { kind: "model-retry", reason } },
        nodeRuns: { extract: { status: "succeeded" }, analyze: { status: "failed" } },
      });
      const recovery = run.waiting?.recovery;
      if (recovery?.kind !== "model-retry") throw new Error("缺少模型重试信息。");
      return { run, recovery };
    }, wait);
    const first = await waiting("rate-limited");
    expect(first.recovery.retryAt).toBeGreaterThan(Date.now());
    await expect(recover(first.recovery.id)).rejects.toThrow(/WORKFLOW_MODEL_RETRY_TOO_EARLY/);
    await qa.restartAgent();
    expect((await waiting("rate-limited")).recovery).toEqual(first.recovery);
    expect(calls()).toEqual(["extract", "analyze"]);
    fault.analysisStatus = 503;
    fault.analysisRetryAfter = undefined;
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThanOrEqual(first.recovery.retryAt!), wait);
    await Promise.all([recover(first.recovery.id), recover(first.recovery.id)]);
    const second = await waiting("unavailable");
    expect(second.recovery.id).not.toBe(first.recovery.id);
    expect(second.recovery.retryAt).toBeUndefined();
    expect(calls()).toEqual(["extract", "analyze", "analyze"]);
    fault.analysisStatus = 200;
    await Promise.all([recover(second.recovery.id), recover(second.recovery.id)]);
    const done = await vi.waitFor(async () => {
      const run = await read();
      expect(run.status, JSON.stringify(run.error)).toBe("succeeded");
      return run;
    }, wait);
    expect(done).toMatchObject({ id, nativeRunId: first.run.nativeRunId, output: { result: { text: contractReport } },
      nodeRuns: { extract: { attempt: 1 }, analyze: { attempt: 3 }, report: { attempt: 1 } } });
    expect(Object.values(done.childRuns ?? {}).filter(child => child.parentNodeId === "analyze").map(child => child.status))
      .toEqual(["failed", "failed", "succeeded"]);
    expect(calls()).toEqual(["extract", "analyze", "analyze", "analyze", "report"]);
  } finally { await qa.close(); }
}, 45_000);

it("凭据或余额故障收敛为明确失败，已取消的模型等待不能再恢复", async () => {
  const qa = await startContractRecoveryFixture({ modelFailure: true });
  try {
    const { api, requests, fault } = qa;
    const wait = { interval: 100, timeout: 10_000 };
    const waitForToken = (id: string, retryAt?: number) => vi.waitFor(async () => {
      const run = await api<WorkflowRunSnapshot>(`/api/workflow-runs/${id}`);
      expect(run).toMatchObject({ status: "waiting", waiting: { recovery: { kind: "model-retry", reason: "unavailable" } } });
      const recovery = run.waiting?.recovery;
      if (recovery?.kind !== "model-retry") throw new Error("缺少模型重试信息。");
      expect(recovery.retryAt).toBe(retryAt);
      return recovery.id;
    }, wait);
    fault.analysisStatus = 503;
    const permanent = await submitContract(qa);
    const retry = await waitForToken(permanent);
    fault.analysisStatus = 402;
    await api(`/api/workflow-runs/${permanent}/recover`, { recoveryId: retry });
    await vi.waitFor(async () => {
      const run = await api<WorkflowRunSnapshot>(`/api/workflow-runs/${permanent}`);
      expect(run).toMatchObject({ status: "failed", error: { code: "WORKFLOW_AGENT_MODEL_ACCESS_DENIED" },
        nodeRuns: { extract: { status: "succeeded" }, analyze: { status: "failed", attempt: 2 } } });
      expect(run.waiting).toBeUndefined();
    }, wait);
    fault.analysisStatus = 503;
    fault.analysisRetryAfter = new Date(Date.now() + 60_000).toUTCString();
    const id = await submitContract(qa);
    const path = `/api/workflow-runs/${id}`;
    const token = await waitForToken(id, Date.parse(fault.analysisRetryAfter));
    await expect(api(`${path}/cancel`, {})).resolves.toMatchObject({ id, status: "cancelled" });
    fault.analysisStatus = 200;
    await expect(api(`${path}/recover`, { recoveryId: token })).rejects.toThrow(/已失效/);
    const calls = requests.filter(request => request.body.model !== "driver").map(request => request.body.model);
    expect(calls).toEqual(["extract", "analyze", "analyze", "extract", "analyze"]);
  } finally { await qa.close(); }
}, 30_000);
