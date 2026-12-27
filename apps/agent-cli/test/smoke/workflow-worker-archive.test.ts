import { WORKFLOW_WORKER_API, type WorkbenchSessionView } from "@orbit/runtime-contracts";
import { WORKFLOW_TOOL_RECONCILIATION_REQUIRED, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { contractArchiveReceipt, startContractArchiveService } from "../fixtures/contract-archive-service.js";
import { contractReport, contractText, startContractRecoveryFixture } from "../fixtures/workflow-crash-recovery.js";
import { startWorkflowWorkerProcess } from "../fixtures/workflow-worker-process.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const token = "workflow-worker-test-only-token-0123456789";
const wait = { interval: 100, timeout: 24_000 };

it.each(["committed", "mismatch", "missing"] as const)("合同归档回执丢失后由独立 Worker 核对 %s 记录，外部只写一次", async lookup => {
  vi.stubEnv("ORBIT_WORKFLOW_WORKER_TOKEN", token);
  vi.stubEnv("ORBIT_WORKFLOW_WORKER_ARCHIVE_MCP_SERVER", "archive");
  vi.stubEnv("AGENT_PRIVACY_EXTERNAL_CAPABILITIES_MODE", "allowlist");
  vi.stubEnv("AGENT_PRIVACY_MCP_ALLOWLIST", "archive");
  vi.stubEnv("AGENT_PERMISSION_MODE", "default");
  const archive = await startContractArchiveService();
  archive.faults.lookup = lookup;
  let lab: Awaited<ReturnType<typeof startContractRecoveryFixture>> | undefined;
  const workers: Awaited<ReturnType<typeof startWorkflowWorkerProcess>>[] = [];
  try {
    lab = await startContractRecoveryFixture({ externalArchiveUrl: archive.url });
    const { api, root, baseUrl, models, prepareArchive, requests } = lab;
    const session = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "driver" });
    const sessionPath = `/api/workbench/sessions/${session.id}`;
    await api(`${sessionPath}/messages`, { turnId: crypto.randomUUID(), revision: session.revision,
      message: `把这份合同归档到外部系统，再用原回执生成报告。${contractText}` });
    const id = await vi.waitFor(async () => {
      const view = await api<WorkbenchSessionView>(sessionPath);
      const run = view.resources.find(item => item.type === "run");
      expect(run).toBeDefined();
      return run!.id;
    }, wait);
    const runPath = `/api/workflow-runs/${id}`;
    expect(await api(runPath)).toMatchObject({ id, status: "queued" });
    const startWorker = async (name: string) => {
      const worker = await startWorkflowWorkerProcess({ name, root, url: baseUrl, models, prepare: prepareArchive });
      workers.push(worker);
      return worker;
    };
    const initial = await startWorker("archive-a");
    await vi.waitFor(async () => {
      const running = await api<WorkflowRunSnapshot>(runPath);
      expect(running.status, JSON.stringify(running.error)).toBe("running");
      expect(archive.writeKeys).toHaveLength(1);
    }, wait);
    expect(archive.lookupKeys).toEqual([]);
    const db = new DatabaseSync(join(root, "bff", "workflows", "workflows.sqlite"), { readOnly: true });
    let attemptId: string;
    try {
      const job = db.prepare("select attempt_id, archive_json from workflow_worker_jobs where run_id=?").get(id) as { attempt_id: string; archive_json: string };
      attemptId = job.attempt_id;
      expect(JSON.parse(job.archive_json)).toMatchObject({ operationId: archive.writeKeys[0] });
      expect(JSON.parse(job.archive_json)).not.toHaveProperty("receipt");
    } finally { db.close(); }
    await initial.close();
    await startWorker("archive-b");
    const succeeded = lookup === "committed";
    const result = await vi.waitFor(async () => {
      const snapshot = await api<WorkflowRunSnapshot>(runPath);
      expect(snapshot.status, JSON.stringify(snapshot.error)).toBe(succeeded ? "succeeded" : "waiting");
      return snapshot;
    }, wait);
    expect(result.id).toBe(id);
    const stale = await fetch(`${baseUrl}${WORKFLOW_WORKER_API}/${id}/archive-receipt`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ attemptId, archiveResult: { state: "committed", operationId: archive.writeKeys[0] } }),
    });
    expect(stale.status).toBe(409);
    await stale.body?.cancel();
    const reports = requests.filter(request => request.body.model === "report");
    if (succeeded) {
      expect(result).toMatchObject({ output: { result: { text: contractReport } }, nodeRuns: {
        ledger: { status: "succeeded", output: { result: { receipt: contractArchiveReceipt } } }, report: { status: "succeeded" },
      } });
      expect(reports).toHaveLength(1);
      expect(JSON.stringify(reports[0]!.body.messages)).toContain(contractArchiveReceipt);
    } else {
      expect(reports).toHaveLength(0);
      expect(result.error).toMatchObject({ code: WORKFLOW_TOOL_RECONCILIATION_REQUIRED, details: { operationId: archive.writeKeys[0] } });
      const view = await api<WorkbenchSessionView>(sessionPath);
      const turnId = crypto.randomUUID();
      await api(`${sessionPath}/messages`, { turnId, revision: view.revision, message: "按原输入复跑归档", replayWorkflowRun: id });
      await vi.waitFor(async () => {
        const updated = await api<WorkbenchSessionView>(sessionPath);
        expect(updated.turns.find(turn => turn.id === turnId)).toMatchObject({ status: "failed", error: { code: "WORKBENCH_RECONCILIATION_REQUIRED" } });
      }, wait);
    }
    let lookups = 1;
    if (lookup === "missing") {
      const firstRecovery = result.waiting!.recovery!.id;
      await api(`${runPath}/recover`, { recoveryId: firstRecovery });
      const secondWait = await vi.waitFor(async () => {
        const snapshot = await api<WorkflowRunSnapshot>(runPath);
        expect(snapshot).toMatchObject({ id, status: "waiting", waiting: { recovery: { kind: "tool-reconciliation" } } });
        expect(snapshot.waiting!.recovery!.id).not.toBe(firstRecovery);
        return snapshot;
      }, wait);
      expect(requests.filter(request => request.body.model === "report")).toHaveLength(0);
      await expect(api(`${runPath}/recover`, { recoveryId: firstRecovery })).rejects.toThrow(/已失效/);
      archive.faults.lookup = "committed";
      const recoveryId = secondWait.waiting!.recovery!.id;
      // 续跑必须经重建后的主对话和 Workflow API，沿用持久化的运行及恢复令牌。
      await lab.restartBff();
      await vi.waitFor(async () => {
        const resumed = await api<WorkbenchSessionView>(sessionPath);
        expect(resumed.resources.filter(item => item.type === "run").map(item => item.id)).toEqual([id]);
        expect(await api<WorkflowRunSnapshot>(runPath)).toEqual(secondWait);
      }, { interval: 100, timeout: 5_000 });
      const recoveries = await Promise.all([
        api<WorkflowRunSnapshot>(`${runPath}/recover`, { recoveryId }),
        api<WorkflowRunSnapshot>(`${runPath}/recover`, { recoveryId }),
      ]);
      for (const run of recoveries) {
        expect(run.id).toBe(id);
        expect(["queued", "running", "succeeded"]).toContain(run.status);
      }
      await vi.waitFor(async () => {
        expect(await api<WorkflowRunSnapshot>(runPath)).toMatchObject({ id, status: "succeeded", output: { result: { text: contractReport } } });
      }, wait);
      expect(await api(`${runPath}/recover`, { recoveryId })).toMatchObject({ id, status: "succeeded" });
      expect(requests.filter(request => request.body.model === "report")).toHaveLength(1);
      const replay = await fetch(`${baseUrl}${runPath}/events?since_id=2`, { signal: AbortSignal.timeout(5_000) });
      expect(replay.status).toBe(200);
      const journal = await replay.text();
      expect(Array.from(journal.matchAll(/^id: (\d+)$/gm), match => Number(match[1]))).toEqual([3, 4, 5, 6, 7, 8, 9]);
      expect(Array.from(journal.matchAll(/^data: (.*)$/gm), match => JSON.parse(match[1]!).status ?? "waiting"))
        .toEqual(["waiting", "queued", "running", "waiting", "queued", "running", "succeeded"]);
      lookups = 3;
    }
    expect(archive.writeKeys).toHaveLength(1);
    expect(archive.lookupKeys).toEqual(Array(lookups).fill(archive.writeKeys[0]));
    expect(await archive.count()).toBe(1);
    const finalView = await api<WorkbenchSessionView>(sessionPath);
    expect(finalView.resources.filter(item => item.type === "run").map(item => item.id)).toEqual([id]);
  } finally {
    try { await Promise.all(workers.map(worker => worker.close())); }
    finally {
      try { await lab?.close(); }
      finally { await archive.close(); vi.unstubAllEnvs(); }
    }
  }
}, 60_000);
