import { WORKFLOW_WORKER_API, WORKFLOW_WORKER_CHECKPOINT_VERSION, type WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { join } from "node:path";
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { contractReport, contractText, startContractRecoveryFixture } from "../fixtures/workflow-crash-recovery.js";
import { startWorkflowWorkerHttps } from "../fixtures/workflow-worker-https.js";
import { startWorkflowWorkerProcess } from "../fixtures/workflow-worker-process.js";

const { DatabaseSync: TestDatabase } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const wait = { interval: 100, timeout: 25_000 };
const token = "workflow-worker-test-only-token-0123456789";

it.skipIf(process.platform === "win32").each(["SIGSTOP", "HTTPS 断连"] as const)("合同审查主对话遭遇%s后从已确认节点继续", async faultType => {
  vi.stubEnv("ORBIT_WORKFLOW_WORKER_TOKEN", token);
  const workers: Awaited<ReturnType<typeof startWorkflowWorkerProcess>>[] = [];
  let qa: Awaited<ReturnType<typeof startContractRecoveryFixture>> | undefined;
  let database: DatabaseSync | undefined;
  let network: Awaited<ReturnType<typeof startWorkflowWorkerHttps>> | undefined;
  try {
    qa = await startContractRecoveryFixture();
    const { api, baseUrl, draft, fault, models, modelProviderState, requests, root } = qa;
    if (faultType === "HTTPS 断连") network = await startWorkflowWorkerHttps(root, baseUrl);
    const https = network;
    database = new TestDatabase(join(root, "bff", "workflows", "workflows.sqlite"), { readOnly: true });
    const startWorker = async (name: string, url = baseUrl, linuxImage?: string) => {
      const worker = await startWorkflowWorkerProcess({ name, root, url, models, certificate: https?.certificate, linuxImage });
      workers.push(worker);
      return worker.child;
    };
    const control = (path: string, body: object, authorized = true) => fetch(`${baseUrl}${WORKFLOW_WORKER_API}${path}`, {
      method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json",
        ...(authorized ? { Authorization: `Bearer ${token}` } : {}) },
    });
    const anonymous = await control("/claim", {}, false);
    expect(anonymous.status).toBe(401);
    await anonymous.body?.cancel();

    const session = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "driver" });
    await api(`/api/workbench/sessions/${session.id}/messages`, { turnId: crypto.randomUUID(), revision: session.revision,
      message: `用「${draft.name}」拆解这份合同的条款、审查风险并生成报告。原文：${contractText}` });
    const sessionPath = `/api/workbench/sessions/${session.id}`;
    const runId = await vi.waitFor(async () => {
      const view = await api<WorkbenchSessionView>(sessionPath);
      const runs = view.resources.filter(item => item.type === "run");
      expect(runs).toHaveLength(1);
      return runs[0]!.id;
    }, wait);
    const runPath = `/api/workflow-runs/${runId}`;
    expect(await api(runPath)).toMatchObject({ id: runId, status: "queued" });
    expect(await api(`/api/workflow-runs?workflowId=${draft.id}&limit=5`)).toEqual({
      items: [expect.objectContaining({ id: runId, status: "queued" })],
    });
    const initial = await startWorker("worker-a", https?.primary.url);
    const calls = () => requests.filter(request => request.body.model !== "driver").map(request => request.body.model);
    await vi.waitFor(() => expect(calls()).toEqual(["extract", "analyze"]), wait);
    const job = database.prepare("select attempt_id,attempts,lease_until,checkpoints_json,command_json is not null as pending from workflow_worker_jobs where run_id=?");
    function lease() { return job.get(runId) as { attempt_id: string; attempts: number; lease_until: number; pending: number; checkpoints_json: string | null }; }
    const first = lease();
    expect(first).toMatchObject({ attempt_id: expect.any(String), attempts: 1, pending: 1 });
    expect(JSON.parse(first.checkpoints_json!)).toEqual([{ nodeId: "extract", result: { text: "条款：账期 30 日" } }]);
    await vi.waitFor(() => {
      expect(lease().attempt_id).toBe(first.attempt_id);
      expect(lease().lease_until).toBeGreaterThan(first.lease_until);
    }, wait);
    expect(await api(runPath)).toMatchObject({ id: runId, status: "running" });
    const busy = await control("/claim", { checkpointVersion: WORKFLOW_WORKER_CHECKPOINT_VERSION });
    expect(busy.status).toBe(200);
    expect(await busy.json()).toEqual({ data: null });
    const leaseDeadline = lease().lease_until;
    const interruptedAt = performance.now();
    if (https) {
      expect(https.primary.claims).toBeGreaterThan(0);
      https.primary.disconnect();
    } else expect(initial.kill("SIGSTOP")).toBe(true);
    fault.holdAnalysis = false;
    const linuxImage = https ? process.env.ORBIT_WORKFLOW_TEST_LINUX_IMAGE : undefined;
    const replacement = await startWorker("worker-b", https?.replacement.url, linuxImage);
    if (https) {
      await vi.waitFor(() => {
        expect(https.primary.stalled).toBeGreaterThan(0);
        expect(modelProviderState.abortedHolds).toBe(1);
        expect(lease()).toMatchObject({ attempt_id: first.attempt_id, lease_until: leaseDeadline });
      }, { timeout: 12_000, interval: 100 });
    }
    await vi.waitFor(() => expect(lease().attempts).toBe(2), wait);
    const takeoverAt = performance.now();
    expect(Date.now()).toBeGreaterThanOrEqual(leaseDeadline);
    const after = await vi.waitFor(async () => {
      const run = await api<WorkflowRunSnapshot>(runPath);
      expect(run.status).toBe("succeeded");
      return run;
    }, wait);
    const completedAt = performance.now();
    const second = lease();
    expect(second).toMatchObject({ attempt_id: expect.any(String), attempts: 2, pending: 0, checkpoints_json: null });
    expect(second.attempt_id).not.toBe(first.attempt_id);
    expect(second.attempt_id).not.toBe(runId);
    expect(replacement.pid).not.toBe(initial.pid);
    expect(calls()).toEqual(["extract", "analyze", "analyze", "report"]);
    const analyses = requests.filter(request => request.body.model === "analyze");
    expect(analyses.map(request => JSON.stringify(request.body.messages).includes("条款：账期 30 日"))).toEqual([true, true]);
    expect(after).toMatchObject({ id: runId, output: { result: { text: contractReport } }, nodeRuns: {
      extract: { status: "succeeded" }, analyze: { status: "succeeded" }, report: { status: "succeeded" },
    } });
    for (const action of ["renew", "finish", "checkpoint"]) {
      const response = await control(`/${runId}/${action}`, { attemptId: first.attempt_id,
        snapshot: { ...after, id: first.attempt_id, output: { result: { text: "旧尝试" } } },
        checkpoint: { nodeId: "analyze", result: { text: "旧尝试" } } });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "WORKFLOW_WORKER_LEASE_LOST" } });
    }
    if (https) {
      expect(https.replacement.claims).toBeGreaterThan(0);
      expect(initial.exitCode).toBeNull();
      const claimsSeen = https.primary.claims;
      https.primary.reconnect();
      await vi.waitFor(() => expect(https.primary.claims).toBeGreaterThan(claimsSeen), wait);
      console.info(`Worker HTTPS recovery (${linuxImage ? "macOS → Linux VM" : "local processes"}): disconnect-to-claim=${Math.round(takeoverAt - interruptedAt)}ms, disconnect-to-result=${Math.round(completedAt - interruptedAt)}ms`);
    } else expect(initial.kill("SIGCONT")).toBe(true);
    const events = await fetch(`${baseUrl}${runPath}/events`, { headers: { "Last-Event-ID": "1" }, signal: AbortSignal.timeout(5000) });
    expect(events.status).toBe(200);
    const journal = (await events.text()).trim().split("\n\n").map(frame => JSON.parse(frame.split("\n")[2]!.slice(6)));
    expect(journal).toMatchObject([{ id: 2, runId, status: "running" }, { id: 3, runId, status: "succeeded" }]);
    expect(await api(runPath)).toEqual(after);
    expect(calls()).toEqual(["extract", "analyze", "analyze", "report"]);
    expect((await api<WorkbenchSessionView>(sessionPath)).resources.filter(item => item.type === "run").map(item => item.id)).toEqual([runId]);
  } finally {
    try { await Promise.all(workers.map(worker => worker.close())); }
    finally {
      database?.close();
      try { await network?.close(); }
      finally {
        try { await qa?.close(); }
        finally { vi.unstubAllEnvs(); }
      }
    }
  }
}, 65_000);
