import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import process from "node:process";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { contractReport, contractText, startContractRecoveryFixture } from "../fixtures/workflow-crash-recovery.js";

const localWorker = { ORBIT_RUNTIME_FAILOVER: "1", AGENT_PRIVACY_PERSISTENCE_MODE: "default" };
const wait = { interval: 150, timeout: 20_000 };

it.skipIf(process.platform === "win32").each(["SIGKILL", "SIGSTOP"] as const)(
  "合同审查主对话在活跃 Worker 收到 %s 后由接替进程自动继续原运行", async signal => {
    const qa = await startContractRecoveryFixture({ agentEnvironment: localWorker });
    try {
      const { api, draft } = qa;
      const initialWorker = qa.workerEvents.find(event => event.event === "runtime.worker.ready");
      expect(initialWorker).toMatchObject({ replacement: false, pid: expect.any(Number) });
      const session = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "driver" });
      await api(`/api/workbench/sessions/${session.id}/messages`, { turnId: crypto.randomUUID(), revision: session.revision,
        message: `用「${draft.name}」拆解这份合同的条款、审查风险并生成报告。原文：${contractText}` });
      const runId = await vi.waitFor(async () => {
        const view = await api<WorkbenchSessionView>(`/api/workbench/sessions/${session.id}`);
        const resource = view.resources.find(item => item.type === "run");
        expect(resource?.id).toBeDefined();
        return resource!.id;
      }, wait);
      const providerCalls = () => qa.requests.filter(request => request.body.model !== "driver").map(request => request.body.model);
      await vi.waitFor(() => expect(providerCalls()).toEqual(["extract", "analyze"]), wait);
      const runPath = `/api/workflow-runs/${runId}`;
      const before = await api<WorkflowRunSnapshot>(runPath);
      expect(before).toMatchObject({ id: runId, status: "running", nativeRunId: expect.any(String),
        nodeRuns: { extract: { status: "succeeded", attempt: 1 }, analyze: { status: "running" } } });
      if (signal === "SIGSTOP") {
        // 模型一直等待但进程仍有心跳，超过一个心跳超时窗口也不会误接管。
        await delay(9_000);
        expect(await api<WorkflowRunSnapshot>(runPath)).toMatchObject({ id: runId, status: "running" });
        expect(qa.workerEvents.filter(event => event.event === "runtime.worker.ready")).toHaveLength(1);
      }
      qa.fault.holdAnalysis = false;
      process.kill(initialWorker!.pid, signal);

      const after = await vi.waitFor(async () => {
        const result = await api<WorkflowRunSnapshot>(runPath);
        expect(result.status).toBe("succeeded");
        return result;
      }, wait);
      const replacement = await vi.waitFor(() => {
        const event = qa.workerEvents.find(item => item.event === "runtime.worker.ready" && item.replacement);
        expect(event?.pid).toBeDefined();
        return event!;
      }, wait);
      const exited = qa.workerEvents.findIndex(event => event.event === "runtime.worker.exited" && event.pid === initialWorker!.pid);
      expect(replacement.pid).not.toBe(initialWorker!.pid);
      expect(exited).toBeGreaterThan(0);
      expect(qa.workerEvents[exited]?.signal).toBe("SIGKILL");
      expect(exited).toBeLessThan(qa.workerEvents.indexOf(replacement));
      if (signal === "SIGSTOP") {
        expect(qa.workerEvents).toContainEqual({ event: "runtime.worker.heartbeat_timeout", pid: initialWorker!.pid });
        expect(() => process.kill(initialWorker!.pid, "SIGCONT")).toThrow(/ESRCH/);
      }
      expect(after).toMatchObject({ id: runId, nativeRunId: before.nativeRunId, output: { result: { text: contractReport } },
        nodeRuns: { extract: { status: "succeeded", attempt: 1 }, analyze: { status: "succeeded", attempt: 2 }, report: { status: "succeeded", attempt: 1 } } });
      expect(providerCalls()).toEqual(["extract", "analyze", "analyze", "report"]);
      expect(Object.values(after.childRuns ?? {}).filter(child => child.parentNodeId === "analyze").map(child => child.status).sort())
        .toEqual(["failed", "succeeded"]);
      const view = await api<WorkbenchSessionView>(`/api/workbench/sessions/${session.id}`);
      expect(view.resources.filter(resource => resource.type === "run").map(resource => resource.id)).toEqual([runId]);
    } finally { await qa.close(); }
  }, 60_000,
);

it("接替进程保留已派发写入的待核对状态和原运行身份", async () => {
  const qa = await startContractRecoveryFixture({ holdTool: "write_file", agentEnvironment: localWorker });
  try {
    const { api, draft } = qa;
    const initialWorker = qa.workerEvents.find(event => event.event === "runtime.worker.ready");
    const run = await api<WorkflowRunSnapshot>("/api/workflow-runs", { workflowId: draft.id, mode: "draft", inputs: { text: contractText } });
    const line = "write_file:contract-30-days.txt\n";
    await vi.waitFor(async () => expect(await readFile(qa.ledger, "utf8")).toBe(line), wait);
    process.kill(initialWorker!.pid, "SIGKILL");
    await vi.waitFor(async () => {
      const result = await api<WorkflowRunSnapshot>(`/api/workflow-runs/${run.id}`);
      expect(result).toMatchObject({ id: run.id, nativeRunId: run.nativeRunId, status: "failed", error: { code: "WORKFLOW_TOOL_RECONCILIATION_REQUIRED" } });
    }, wait);
    expect(await readFile(qa.ledger, "utf8")).toBe(line);
    await vi.waitFor(() => expect(qa.workerEvents.filter(event => event.event === "runtime.worker.ready")).toHaveLength(2), wait);
  } finally { await qa.close(); }
}, 60_000);
