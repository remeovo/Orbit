import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MastraWorkflowRunRepository } from "../../../../src/mastra/storage/workflow-run-repository.js";
import { TENANT_WORKFLOW_QUOTAS } from "@orbit/service-auth";
import { resolveMastraRuntimePaths } from "../../../../src/mastra/storage/paths.js";

let root = "";

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

function storedRun(runId = "run-1") {
  return {
    snapshot: {
      id: runId,
      workflowId: "workflow-1",
      mode: "draft" as const,
      status: "running" as const,
      createdAt: 1,
      startedAt: 1,
      inputs: {},
      nodeRuns: {},
    },
    nativeRunId: `native-${runId}`,
    runtimeWorkflowId: "runtime-1",
    ir: {
      irVersion: 1 as const,
      schemaVersion: 2 as const,
      source: { kind: "draft" as const, workflowId: "workflow-1", revision: 1, migrated: false },
      nodes: [],
      edges: [],
      topology: { orderedNodeIds: [], entryNodeIds: [], terminalNodeIds: [], dependencies: {}, dependents: {} },
      resourceBudget: {
        limits: { maxNodes: 1, maxEdges: 1, maxEstimatedSteps: 1, maxParallelism: 1, maxRuntimeMs: 1, maxOutputBytes: 1 },
        estimate: { nodeCount: 0, edgeCount: 0, estimatedSteps: 0, maxParallelism: 0 },
      },
      dependencies: [],
    },
  };
}

async function collectExpired(repository: MastraWorkflowRunRepository) {
  const removed: string[] = [];
  for await (const runId of repository.cleanupExpired()) removed.push(runId);
  return removed;
}

describe("mastra/storage/workflow-run-repository", () => {
  it("迁移并保留旧文件，按运行 ID 更新 SQLite，重启后不会导入旧记录覆盖新终态", async () => {
    root = await mkdtemp(path.join(tmpdir(), "orbit-legacy-workflow-runs-"));
    const { mappingsRoot } = resolveMastraRuntimePaths(root);
    await mkdir(mappingsRoot, { recursive: true });
    const legacy = path.join(mappingsRoot, "workflow-runs.json");
    const running = storedRun();
    const completed = {
      ...storedRun("complete"),
      snapshot: { ...storedRun("complete").snapshot, status: "succeeded" as const, output: { text: "工作流".repeat(90_000) } },
      retentionExpiresAt: 90,
      interruptDecision: { interruptId: "i", idempotencyKey: "key", decisionHash: "hash", createdAt: 10, expiresAt: 80 },
    };
    const original = JSON.stringify({ schemaVersion: 1, records: { [running.snapshot.id]: running, complete: completed } }, null, 2);
    await writeFile(legacy, original);
    const repository = new MastraWorkflowRunRepository({ root, persistenceEnabled: true, now: () => 20 });

    await expect(repository.get("complete")).resolves.toEqual(completed);
    const updated = await repository.update({ ...running, snapshot: { ...running.snapshot, status: "failed" } });
    await expect(new MastraWorkflowRunRepository({ root, now: () => 20 }).get(running.snapshot.id)).resolves.toEqual(updated);
    expect(await readFile(legacy, "utf8")).toBe(original);
    await expect(collectExpired(new MastraWorkflowRunRepository({ root, now: () => 100 }))).resolves.toEqual(["complete"]);
    await expect(new MastraWorkflowRunRepository({ root, now: () => 20 }).get("complete")).resolves.toBeNull();
  });

  it("旧文件尾部损坏时回滚已导入行，同一仓库可以在文件修复后重试", async () => {
    root = await mkdtemp(path.join(tmpdir(), "orbit-truncated-workflow-runs-"));
    const { mappingsRoot } = resolveMastraRuntimePaths(root);
    await mkdir(mappingsRoot, { recursive: true });
    const legacy = path.join(mappingsRoot, "workflow-runs.json");
    await writeFile(legacy, `{"schemaVersion":1,"records":{"run-1":${JSON.stringify(storedRun())},`);
    const repository = new MastraWorkflowRunRepository({ root, persistenceEnabled: true });
    await expect(repository.get("run-1")).rejects.toThrow();
    await writeFile(legacy, JSON.stringify({ schemaVersion: 1, records: { replacement: storedRun("replacement") } }));
    await expect(repository.get("replacement")).resolves.toEqual(storedRun("replacement"));
    await expect(repository.get("run-1")).resolves.toBeNull();
  });

  it("同组织并发创建最多接受固定额度，waiting 和重启仍占额，终态释放且 issuer 隔离", async () => {
    root = await mkdtemp(path.join(tmpdir(), "orbit-tenant-run-quota-"));
    const tenant = { issuer: "issuer", tenantId: "org", subject: "alice" };
    let repository = new MastraWorkflowRunRepository({ root, persistenceEnabled: true });
    const second = new MastraWorkflowRunRepository({ root, persistenceEnabled: true });
    const results = await Promise.allSettled(Array.from({ length: 9 }, (_, index) => (index % 2 ? second : repository).create({
      ...storedRun(`quota-${index}`), tenant: { ...tenant, subject: `member-${index}` },
    })));
    const accepted = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    expect(accepted).toHaveLength(TENANT_WORKFLOW_QUOTAS.unfinishedRuns);
    expect(results.filter((result) => result.status === "rejected").map((result) => result.reason))
      .toEqual(Array.from({ length: 4 }, () => expect.objectContaining({ statusCode: 429, code: "WORKFLOW_CONCURRENCY_LIMIT" })));
    const first = accepted[0]!;
    await repository.update({ ...first, snapshot: { ...first.snapshot, status: "waiting" } });
    repository = new MastraWorkflowRunRepository({ root, persistenceEnabled: true });
    await expect(repository.create({ ...storedRun("blocked-after-restart"), tenant })).rejects.toMatchObject({ code: "WORKFLOW_CONCURRENCY_LIMIT" });
    expect(await repository.get("blocked-after-restart")).toBeNull();
    await expect(repository.create({ ...storedRun("other-issuer"), tenant: { ...tenant, issuer: "another" } })).resolves.toBeTruthy();
    await repository.update({ ...first, snapshot: { ...first.snapshot, status: "cancelled" } });
    await expect(repository.create({ ...storedRun("slot-reused"), tenant })).resolves.toBeTruthy();
  });

  it("全局容量约束不同组织的未完成运行，已有记录幂等读取不重复占额", async () => {
    const repository = new MastraWorkflowRunRepository({ persistenceEnabled: false });
    const records = Array.from({ length: TENANT_WORKFLOW_QUOTAS.globalUnfinishedRuns }, (_, index) => ({
      ...storedRun(`global-${index}`), tenant: { issuer: "issuer", tenantId: `org-${index}`, subject: "alice" },
    }));
    await Promise.all(records.map((record) => repository.create(record)));
    await expect(repository.create(records[0]!)).resolves.toEqual(records[0]);
    await expect(repository.create({ ...storedRun("global-blocked"), tenant: { issuer: "issuer", tenantId: "another", subject: "alice" } }))
      .rejects.toMatchObject({ statusCode: 429, code: "WORKFLOW_CAPACITY_LIMIT" });
  });

  it("审批回执扩充完整记录后也受预算限制，失败时不登记回执", async () => {
    const repository = new MastraWorkflowRunRepository({ persistenceEnabled: false });
    const current = storedRun();
    await repository.create(current);
    await expect(repository.claimInterruptDecision({ runId: current.snapshot.id, interruptId: "i",
      idempotencyKey: "x".repeat(8_388_608), decisionHash: "hash" })).rejects.toMatchObject({ code: "WORKFLOW_OUTPUT_LIMIT_EXCEEDED" });
    expect(await repository.get(current.snapshot.id)).toEqual(current);
  });

  it("拒绝过大产品 snapshot，原有运行记录仍可查询和收敛为失败", async () => {
    const repository = new MastraWorkflowRunRepository({ persistenceEnabled: false });
    const current = storedRun();
    await repository.create(current);
    await expect(repository.update({ ...current, snapshot: { ...current.snapshot, output: { text: "x".repeat(4_194_304) } } })).rejects.toMatchObject({ code: "WORKFLOW_OUTPUT_LIMIT_EXCEEDED" });
    expect(await repository.get(current.snapshot.id)).toEqual(current);
    await repository.update({ ...current, snapshot: { ...current.snapshot, status: "failed" } });
    expect(await repository.get(current.snapshot.id)).toMatchObject({ snapshot: { status: "failed" } });
  });
  it("运行的组织身份与执行 owner 在创建后不可修改", async () => {
    const repository = new MastraWorkflowRunRepository({ persistenceEnabled: false });
    const record = { ...storedRun(), ownerId: "tenant-owner", tenant: { issuer: "issuer", tenantId: "org-a", subject: "user-a" } };
    await repository.create(record);
    await expect(repository.update({ ...record, tenant: { ...record.tenant, tenantId: "org-b" } }))
      .rejects.toMatchObject({ code: "RUNTIME_TERMINAL_CONFLICT" });
    await expect(repository.update({ ...record, ownerId: "other-owner" }))
      .rejects.toMatchObject({ code: "RUNTIME_TERMINAL_CONFLICT" });
    expect(await repository.get(record.snapshot.id)).toEqual(record);
  });
  it("两个并发写入分别确认，旧快照更新不能覆盖未确认调用", async () => {
    root = await mkdtemp(path.join(tmpdir(), "orbit-workflow-tool-receipts-"));
    const repository = new MastraWorkflowRunRepository({ root, persistenceEnabled: true });
    const running = await repository.create(storedRun());
    const runId = running.snapshot.id;
    const [first, second] = await Promise.all([
      repository.recordToolDispatch(runId, "writer", "write_file"),
      repository.recordToolDispatch(runId, "writer", "write_file"),
    ]);
    expect(first).not.toBe(second);
    await repository.confirmToolDispatch(runId, first);
    await repository.update(running);
    const reopened = new MastraWorkflowRunRepository({ root, persistenceEnabled: true });
    await expect(reopened.get(runId)).resolves.toMatchObject({ pendingToolWrites: { [second]: { nodeId: "writer", toolId: "write_file" } }, confirmedToolWrites: ["writer"] });
    expect(Object.keys((await reopened.get(runId))!.pendingToolWrites!)).toEqual([second]);
    await reopened.confirmToolDispatch(runId, second);
    await reopened.update({ ...running, snapshot: { ...running.snapshot, status: "succeeded" } });
    expect((await repository.get(runId))?.pendingToolWrites).toBeUndefined();
    await expect(repository.recordToolDispatch(runId, "writer", "write_file")).rejects.toMatchObject({ code: "RUNTIME_TERMINAL_CONFLICT" });
  });

  it("并发只预留一个归档操作，回执确认后冲突输入和回执均不能覆盖原记录", async () => {
    root = await mkdtemp(path.join(tmpdir(), "orbit-workflow-archive-receipt-"));
    const repository = new MastraWorkflowRunRepository({ root, persistenceEnabled: true });
    const running = await repository.create(storedRun());
    const runId = running.snapshot.id;
    const input = { nodeId: "archive", toolId: "mcp__archive__archive_contract", binding: "server", inputHash: "original-input" };
    const [first, duplicate] = await Promise.all([
      repository.beginArchiveWrite(runId, input), repository.beginArchiveWrite(runId, input),
    ]);
    expect(first).toMatchObject({ created: true });
    expect(duplicate).toEqual({ created: false, write: first.write });
    await repository.confirmArchiveWrite(runId, first.write.operationId, "receipt-1");
    await repository.update(running);
    const reopened = new MastraWorkflowRunRepository({ root, persistenceEnabled: true });
    await expect(reopened.beginArchiveWrite(runId, { ...input, inputHash: "different-input" }))
      .rejects.toMatchObject({ code: "RUNTIME_TERMINAL_CONFLICT" });
    await expect(reopened.confirmArchiveWrite(runId, first.write.operationId, "different-receipt"))
      .rejects.toMatchObject({ code: "RUNTIME_TERMINAL_CONFLICT" });
    await expect(reopened.beginArchiveWrite(runId, input)).resolves.toEqual({ created: false, write: { ...first.write, receipt: "receipt-1" } });
    await expect(reopened.get(runId)).resolves.toMatchObject({ pendingToolWrites: {}, confirmedToolWrites: [input.nodeId] });
  });

  it("持久化恢复元数据并保持 Workflow 终态不可逆", async () => {
    root = await mkdtemp(path.join(tmpdir(), "orbit-mastra-workflow-runs-"));
    const repository = new MastraWorkflowRunRepository({ root });
    const running = storedRun();
    await repository.create(running);
    const completed = await repository.update({
      ...running,
      snapshot: { ...running.snapshot, status: "succeeded", finishedAt: 2 },
    });

    await expect(repository.update({
      ...completed,
      snapshot: { ...completed.snapshot, status: "failed" },
    })).resolves.toEqual(completed);
    await expect(new MastraWorkflowRunRepository({ root }).get("run-1")).resolves.toEqual(completed);
  });

  it("decision receipt 只在当前 run 内提供幂等/冲突语义，并按 TTL 清理", async () => {
    root = await mkdtemp(path.join(tmpdir(), "orbit-mastra-workflow-receipt-"));
    let now = 100;
    const repository = new MastraWorkflowRunRepository({
      root,
      now: () => now,
      decisionTtlMs: 20,
      terminalRetentionMs: 40,
    });
    const running = storedRun("receipt-run");
    await repository.create(running);

    await expect(repository.claimInterruptDecision({
      runId: "receipt-run",
      interruptId: "interrupt-1",
      idempotencyKey: "decision-1",
      decisionHash: "hash-1",
    })).resolves.toBe("claimed");
    await expect(repository.claimInterruptDecision({
      runId: "receipt-run",
      interruptId: "interrupt-1",
      idempotencyKey: "decision-1",
      decisionHash: "hash-conflict",
    })).resolves.toBe("conflict");

    const claimed = await repository.get("receipt-run");
    const completed = await repository.update({
      ...claimed!,
      snapshot: { ...claimed!.snapshot, status: "succeeded", finishedAt: now },
    });
    await expect(repository.claimInterruptDecision({
      runId: "receipt-run",
      interruptId: "interrupt-1",
      idempotencyKey: "decision-1",
      decisionHash: "hash-1",
    })).resolves.toBe("replay");

    now = 121;
    const retained = await repository.get("receipt-run");
    expect(retained).toMatchObject({ snapshot: { status: "succeeded" } });
    expect(retained).not.toHaveProperty("interruptDecision");
    now = 141;
    await expect(collectExpired(repository)).resolves.toEqual(["receipt-run"]);
    await expect(repository.get("receipt-run")).resolves.toBeNull();
    expect(completed.retentionExpiresAt).toBe(140);
  });

  it("过期历史按批清理，并返回每条记录的 ID", async () => {
    const repository = new MastraWorkflowRunRepository({ persistenceEnabled: false, now: () => 100 });
    const ids = Array.from({ length: 140 }, (_, index) => `old-${index}`);
    await Promise.all(ids.map((id) => {
      const run = storedRun(id);
      return repository.create({ ...run, snapshot: { ...run.snapshot, status: "succeeded" }, retentionExpiresAt: 99 });
    }));
    await repository.create(storedRun("active"));
    expect((await collectExpired(repository)).sort()).toEqual(ids.sort());
    await expect(collectExpired(repository)).resolves.toEqual([]);
    await expect(repository.get("active")).resolves.toEqual(storedRun("active"));
  });

  it("waiting run 不因 decision TTL 到期被提前删除", async () => {
    root = await mkdtemp(path.join(tmpdir(), "orbit-mastra-workflow-waiting-retention-"));
    let now = 10;
    const repository = new MastraWorkflowRunRepository({ root, now: () => now, decisionTtlMs: 5, terminalRetentionMs: 5 });
    const waiting = {
      ...storedRun("waiting-run"),
      snapshot: { ...storedRun("waiting-run").snapshot, status: "waiting" as const },
    };
    await repository.create(waiting);
    await repository.claimInterruptDecision({
      runId: "waiting-run",
      interruptId: "interrupt-waiting",
      idempotencyKey: "decision-waiting",
      decisionHash: "hash-waiting",
    });
    now = 20;

    await expect(collectExpired(repository)).resolves.toEqual([]);
    const retained = await repository.get("waiting-run");
    expect(retained).toMatchObject({ snapshot: { status: "waiting" } });
    expect(retained).not.toHaveProperty("interruptDecision");
  });
});
