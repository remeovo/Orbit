import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { expect, it, vi } from "vitest";
import { contractArchiveReceipt, startContractArchiveService } from "../fixtures/contract-archive-service.js";
import { contractReport, contractText, startContractRecoveryFixture } from "../fixtures/workflow-crash-recovery.js";

it("外部归档已提交、回执丢失后，只按原操作 ID 查回回执并在原运行继续", async () => {
  const archive = await startContractArchiveService();
  const { writeKeys, lookupKeys, faults } = archive;
  faults.lookup = "missing";
  let qa: Awaited<ReturnType<typeof startContractRecoveryFixture>> | undefined;
  try {
    qa = await startContractRecoveryFixture({ externalArchiveUrl: archive.url, crashAfterArchiveReceipt: true });
    const { api, requests } = qa;
    const session = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "driver" });
    const sessionPath = `/api/workbench/sessions/${session.id}`;
    await api(`${sessionPath}/messages`, { turnId: crypto.randomUUID(), revision: session.revision, message: `将合同归档到外部系统，再按回执生成报告。${contractText}` });
    const wait = { interval: 100, timeout: 10_000 };
    const id = await vi.waitFor(async () => {
      const view = await api<WorkbenchSessionView>(sessionPath);
      const run = view.resources.find(item => item.type === "run");
      expect(run).toBeDefined();
      const snapshot = await api<WorkflowRunSnapshot>(`/api/workflow-runs/${run!.id}`);
      expect(snapshot.status, JSON.stringify(snapshot.nodeRuns.ledger)).toBe("running");
      expect(writeKeys).toHaveLength(1);
      return run!.id;
    }, wait);
    const path = `/api/workflow-runs/${id}`;
    const read = () => api<WorkflowRunSnapshot>(path);
    const original = await read();
    expect(original.status).toBe("running");
    await qa.restartAgent();
    const waiting = async (reason: string, previous?: string) => vi.waitFor(async () => {
      const run = await read();
      expect(run).toMatchObject({ id, nativeRunId: original.nativeRunId, status: "waiting",
        waiting: { nodeId: "ledger", reason: expect.stringContaining(reason), recovery: { kind: "tool-reconciliation" } } });
      const token = run.waiting!.recovery!.id;
      expect(token).not.toBe(previous);
      return token;
    }, wait);
    const first = await waiting("结果待核对");
    expect(writeKeys[0]).toMatch(/^[a-f0-9-]{36}$/);
    expect(lookupKeys).toHaveLength(0);
    const recover = (recoveryId: string) => api(`${path}/recover`, { recoveryId });
    await Promise.all([recover(first), recover(first)]);
    const second = await waiting("暂未查到", first);
    expect(lookupKeys).toEqual(writeKeys);
    faults.lookup = "mismatch";
    await recover(second);
    const third = await waiting("不匹配", second);
    await expect(recover(first)).rejects.toThrow(/已失效/);
    faults.lookup = "error";
    await recover(third);
    const fourth = await waiting("查询失败", third);
    expect(requests.filter(item => item.body.model === "report")).toHaveLength(0);
    expect(lookupKeys).toEqual(Array(3).fill(writeKeys[0]));

    faults.lookup = "committed";
    // 回执已持久化，但原生步骤还没继续时再次崩溃。
    await expect(recover(fourth)).rejects.toThrow();
    await qa.restartAgent();
    expect(await waiting("查询失败")).toBe(fourth);
    await Promise.all([recover(fourth), recover(fourth)]);
    const completed = await vi.waitFor(async () => {
      const run = await read();
      expect(run.status, JSON.stringify(run.error)).toBe("succeeded");
      return run;
    }, wait);
    expect(completed).toMatchObject({ id, nativeRunId: original.nativeRunId, output: { result: { text: contractReport } },
      nodeRuns: { ledger: { status: "succeeded", output: { result: { receipt: contractArchiveReceipt } } }, report: { status: "succeeded" } } });
    const reports = requests.filter(item => item.body.model === "report");
    expect(reports).toHaveLength(1);
    expect(JSON.stringify(reports[0]!.body.messages)).toContain(contractArchiveReceipt);
    expect(writeKeys).toHaveLength(1);
    expect(lookupKeys).toEqual(Array(4).fill(writeKeys[0]));
    expect(await archive.count()).toBe(1);
  } finally {
    try { await qa?.close(); }
    finally { await archive.close(); }
  }
}, 45_000);

it("正常收到归档回执时直接交付报告，外部不需要查询", async () => {
  const archive = await startContractArchiveService();
  archive.faults.write = "committed";
  let qa: Awaited<ReturnType<typeof startContractRecoveryFixture>> | undefined;
  try {
    qa = await startContractRecoveryFixture({ externalArchiveUrl: archive.url });
    const { api, requests } = qa;
    const session = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "driver" });
    const path = `/api/workbench/sessions/${session.id}`;
    await api(`${path}/messages`, { turnId: crypto.randomUUID(), revision: session.revision, message: `归档这份合同并交付报告。${contractText}` });
    await vi.waitFor(async () => {
      const view = await api<WorkbenchSessionView>(path);
      const run = view.resources.find(item => item.type === "run");
      expect(run).toBeDefined();
      const snapshot = await api<WorkflowRunSnapshot>(`/api/workflow-runs/${run!.id}`);
      expect(snapshot, JSON.stringify(snapshot.error)).toMatchObject({ status: "succeeded",
        nodeRuns: { ledger: { output: { result: { receipt: contractArchiveReceipt } } } } });
    }, { interval: 100, timeout: 10_000 });
    expect(archive.writeKeys).toHaveLength(1);
    expect(archive.lookupKeys).toEqual([]);
    expect(await archive.count()).toBe(1);
    expect(JSON.stringify(requests.find(item => item.body.model === "report")?.body.messages)).toContain(contractArchiveReceipt);
  } finally {
    try { await qa?.close(); }
    finally { await archive.close(); }
  }
}, 30_000);
