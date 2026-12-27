import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinNodeRegistry, DEFAULT_AGENT_CONFIGURATION, WORKFLOW_TOOL_RECONCILIATION_REQUIRED, workflowRunReplayBlock, type AgentVersion, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { expect, it } from "vitest";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
import { SqliteWorkflowRunsRepository } from "../../../src/workflow-runs/sqlite-workflow-runs.repository.js";
import { WorkflowWorkerQueue } from "../../../src/workflow-runs/workflow-worker-queue.js";
import { SqliteWorkflowsRepository } from "../../../src/workflows/sqlite-workflows.repository.js";
import { createTestDraft } from "../workflows/test-fixtures.js";

function openQueue(workflowDatabasePath: string, enabled = true, archiveToolId?: string) {
  const storage = new WorkflowDatabase({ workflowDatabasePath });
  const runs = new SqliteWorkflowRunsRepository(storage);
  return { storage, runs, queue: new WorkflowWorkerQueue(storage, runs, enabled, archiveToolId) };
}

it("取消运行会撤销活跃租约、清除任务正文并阻止再次领取", () => {
  const { storage, runs, queue } = openQueue(":memory:");
  try {
    const run = queue.enqueue({ workflow: createTestDraft(), mode: "draft" });
    const lease = queue.claim()!;
    expect(lease.runId).toBe(run.id);
    expect(queue.cancel(run.id)).toMatchObject({ id: run.id, status: "cancelled" });
    const stale: WorkflowRunSnapshot = { ...run, id: lease.attemptId, status: "succeeded" };
    expect(queue.renew(run.id, lease.attemptId)).toBe(false);
    expect(queue.finish(run.id, lease.attemptId, stale)).toBe(false);
    expect(queue.claim()).toBeNull();
    expect(queue.get(run.id)).toMatchObject({ status: "cancelled" });
    expect(runs.listEvents(run.id, 0).map(event => event.type === "run.status" && event.status)).toEqual(["queued", "running", "cancelled"]);
    expect(storage.database.prepare("select command_json,attempt_id from workflow_worker_jobs where run_id=?").get(run.id))
      .toEqual({ command_json: null, attempt_id: null });
  } finally { storage.onModuleDestroy(); }
});

it("BFF 重启后保留已领取的任务，最后一次租约过期后写入一次失败事件", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-worker-queue-"));
  const file = join(root, "workflow.sqlite");
  let services = openQueue(file);
  try {
    const now = Date.now() - 45_000;
    const run = services.queue.enqueue({ workflow: createTestDraft(), mode: "draft" });
    const first = services.queue.claim(now)!;
    services.storage.onModuleDestroy();
    // 即使重启时关闭新的队列入口，已有产品运行仍可读取和收尾。
    services = openQueue(file, false);
    expect(services.queue.get(run.id)).toMatchObject({ status: "running" });
    expect(services.queue.claim(now + 14_999)).toBeNull();
    const second = services.queue.claim(now + 15_000)!;
    const third = services.queue.claim(now + 30_000)!;
    expect([first.runId, second.runId, third.runId]).toEqual([run.id, run.id, run.id]);
    expect(new Set([first.attemptId, second.attemptId, third.attemptId]).size).toBe(3);
    expect(services.queue.renew(run.id, third.attemptId, now + 45_000)).toBe(false);
    expect(services.queue.get(run.id)).toMatchObject({ status: "failed", error: { code: "WORKFLOW_WORKER_ATTEMPTS_EXHAUSTED" } });
    expect(services.queue.claim()).toBeNull();
    expect(services.runs.listEvents(run.id, 2)).toMatchObject([
      { id: 3, type: "run.status", status: "failed", error: { code: "WORKFLOW_WORKER_ATTEMPTS_EXHAUSTED" } },
    ]);
  } finally {
    services.storage.onModuleDestroy();
    await rm(root, { recursive: true, force: true });
  }
});

it("成功回执重发只确认收讫，过期和旧尝试不能提交结果", () => {
  const { storage, runs, queue } = openQueue(":memory:");
  try {
    const now = Date.now();
    const run = queue.enqueue({ workflow: createTestDraft(), mode: "draft" });
    const first = queue.claim(now)!;
    const result: WorkflowRunSnapshot = { ...run, id: first.attemptId, status: "succeeded", output: { accepted: true } };
    expect(queue.finish(run.id, first.attemptId, result, now + 15_000)).toBe(false);
    const second = queue.claim(now + 15_000)!;
    expect(queue.finish(run.id, first.attemptId, result, now + 15_001)).toBe(false);
    expect(queue.finish(run.id, second.attemptId, { ...result, id: second.attemptId }, now + 15_001)).toBe(true);
    expect(queue.finish(run.id, second.attemptId, { ...result, id: second.attemptId, output: { accepted: false } }, now + 30_000)).toBe(true);
    expect(queue.renew(run.id, second.attemptId, now + 30_000)).toBe(false);
    expect(queue.get(run.id)).toMatchObject({ status: "succeeded", output: { accepted: true } });
    expect(runs.listEvents(run.id, 2)).toMatchObject([{ id: 3, status: "succeeded" }]);
  } finally { storage.onModuleDestroy(); }
});

it("接管沿用 BFF 重启前的检查点，拒绝越序、覆盖、过期和已取消的写入", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-worker-checkpoint-"));
  const file = join(root, "workflow.sqlite");
  let services = openQueue(file);
  try {
    const workflow = createTestDraft();
    const agent = builtinNodeRegistry.get("agent")!;
    const config = { ...agent.createDefaultConfig(), agentProfileId: "reviewer", agentVersionId: "reviewer-v1",
      outputSchema: DEFAULT_AGENT_CONFIGURATION.outputSchema };
    const version: AgentVersion = { id: config.agentVersionId, agentProfileId: config.agentProfileId, version: 1, contentHash: "fixture",
      name: "合同审查", description: "", instructions: [], modelId: "fixture", toolPolicy: { allowedToolIds: [] }, skillPolicy: { bindings: [] },
      outputSchema: config.outputSchema, createdBy: "local", releaseNotes: "", createdAt: 1 };
    workflow.nodes.splice(1, 0, ...["extract", "review"].map(id => ({ kind: "builtin" as const, type: "agent" as const, id, label: id,
      version: agent.version, position: { x: 0, y: 20 }, config, ports: agent.createPorts(config) })));
    workflow.edges = workflow.nodes.slice(1).map((node, index) => ({ id: `edge-${index}`,
      source: { nodeId: workflow.nodes[index]!.id, portId: index === 0 ? "out" : "result" }, target: { nodeId: node.id, portId: "in" } }));
    const run = services.queue.enqueue({ workflow, mode: "draft", agentDependencies: [version] });
    const now = Date.now();
    expect(services.queue.claim(now)).toBeNull();
    const first = services.queue.claim(now, true)!;
    expect(first.checkpoints).toEqual([]);
    const extracted = { nodeId: "extract", result: { text: "账期 30 日" } };
    const reviewed = { nodeId: "review", result: { text: "需复核" } };
    expect(() => services.queue.saveCheckpoint(run.id, first.attemptId, reviewed, now)).toThrow();
    expect(() => services.queue.saveCheckpoint(run.id, first.attemptId, { ...extracted, result: { text: 30 } }, now)).toThrow();
    expect(services.queue.saveCheckpoint(run.id, first.attemptId, extracted, now)).toBe(true);
    expect(services.queue.saveCheckpoint(run.id, first.attemptId, extracted, now)).toBe(true);
    expect(() => services.queue.saveCheckpoint(run.id, first.attemptId, { ...extracted, result: { text: "覆盖" } }, now)).toThrow();
    services.storage.onModuleDestroy();
    services = openQueue(file);
    expect(services.queue.claim(now + 15_000)).toBeNull();
    expect(services.queue.saveCheckpoint(run.id, first.attemptId, reviewed, now + 15_000)).toBe(false);
    const second = services.queue.claim(now + 15_000, true)!;
    expect(second).toMatchObject({ runId: run.id, checkpoints: [extracted] });
    expect(services.queue.saveCheckpoint(run.id, first.attemptId, reviewed, now + 15_001)).toBe(false);
    expect(services.queue.cancel(run.id)).toMatchObject({ status: "cancelled" });
    expect(services.queue.saveCheckpoint(run.id, second.attemptId, reviewed, now + 15_001)).toBe(false);
    expect(services.storage.database.prepare("select checkpoints_json from workflow_worker_jobs where run_id=?").get(run.id)).toEqual({ checkpoints_json: null });
  } finally {
    services.storage.onModuleDestroy();
    await rm(root, { recursive: true, force: true });
  }
});

it("从 v32 升级后，在途任务保留原租约和执行语义", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-worker-v32-"));
  const file = join(root, "workflow.sqlite");
  let services = openQueue(file);
  try {
    const run = services.queue.enqueue({ workflow: createTestDraft(), mode: "draft" });
    const now = Date.now();
    const first = services.queue.claim(now)!;
    services.storage.database.exec("alter table workflow_worker_jobs drop column checkpoints_json; alter table workflow_worker_jobs drop column archive_tool_id; alter table workflow_worker_jobs drop column archive_json; alter table workflow_worker_jobs drop column archive_recovery_id; delete from schema_migrations where version>=33");
    services.storage.onModuleDestroy();
    services = openQueue(file);
    expect(services.storage.health().migrationVersion).toBe(36);
    expect(services.queue.renew(run.id, first.attemptId, now + 1)).toBe(true);
    const lease = services.queue.claim(now + 15_001)!;
    expect(lease.runId).toBe(run.id);
    expect(lease.checkpoints).toBeUndefined();
  } finally {
    services.storage.onModuleDestroy();
    await rm(root, { recursive: true, force: true });
  }
});


it.each(["recover", "cancel"] as const)("首次派发后，BFF 重启和归档核对都保留同一操作（%s）", async action => {
  const root = await mkdtemp(join(tmpdir(), "orbit-worker-archive-"));
  const file = join(root, "workflow.sqlite");
  const toolId = "mcp__archive__archive_contract";
  let services = openQueue(file, true, toolId);
  try {
    const workflow = createTestDraft();
    const tool = builtinNodeRegistry.get("tool")!;
    const agent = builtinNodeRegistry.get("agent")!;
    const toolConfig = { ...tool.createDefaultConfig(), toolId, arguments: { content: { kind: "literal" as const, value: "账期 30 日" } } };
    const config = { ...agent.createDefaultConfig(), agentProfileId: "reviewer", agentVersionId: "reviewer-v1" };
    const version: AgentVersion = { id: config.agentVersionId, agentProfileId: config.agentProfileId, version: 1, contentHash: "fixture",
      name: "合同审查", description: "", instructions: [], modelId: "fixture", toolPolicy: { allowedToolIds: [] }, skillPolicy: { bindings: [] },
      outputSchema: config.outputSchema, createdBy: "local", releaseNotes: "", createdAt: 1 };
    workflow.nodes.splice(1, 0,
      { kind: "builtin", type: "tool", id: "archive", label: "归档", version: tool.version, position: { x: 0, y: 20 }, config: toolConfig, ports: tool.createPorts(toolConfig) },
      { kind: "builtin", type: "agent", id: "report", label: "报告", version: agent.version, position: { x: 0, y: 40 }, config, ports: agent.createPorts(config) });
    workflow.edges = workflow.nodes.slice(1).map((node, index) => ({ id: `edge-${index}`,
      source: { nodeId: workflow.nodes[index]!.id, portId: index === 0 ? "out" : "result" }, target: { nodeId: node.id, portId: "in" } }));
    const draft = new SqliteWorkflowsRepository(services.storage).createDraft(workflow);
    services.storage.database.prepare("insert into workflow_regressions (issuer,tenant_id,workflow_id,suite_id,text) values ('','',?,?,?)")
      .run(draft.id, "archive-suite", "合同归档回归用例");
    const run = services.queue.enqueue({ workflow: draft, mode: "draft", agentDependencies: [version] });
    const { id } = run;
    const now = Date.now();
    expect(services.queue.claim(now, true)).toBeNull();
    expect(services.queue.claim(now, true, "mcp__other__archive_contract")).toBeNull();
    const first = services.queue.claim(now, true, toolId)!;
    const intent = { nodeId: "archive", inputHash: "a".repeat(64), binding: "b".repeat(64) };
    expect(() => services.queue.beginArchive(id, first.attemptId, { ...intent, nodeId: "report" }, now)).toThrow();
    const write = services.queue.beginArchive(id, first.attemptId, intent, now)!;
    expect(write).toMatchObject({ operationId: expect.any(String), mayWrite: true });
    expect(services.queue.beginArchive(id, first.attemptId, intent, now)).toEqual({ ...write, mayWrite: false });
    // 从 v34 在途归档升级，必须保留首次派发意图。
    services.storage.database.exec(`drop table evaluation_tasks; drop table evaluation_experiments;
      drop table evaluation_regression_versions; drop table evaluation_regression_sets; drop table evaluation_datasets;
      alter table workflow_worker_jobs drop column archive_recovery_id; delete from schema_migrations where version >= 35;`);
    services.storage.onModuleDestroy();
    services = openQueue(file, true, toolId);
    expect(services.storage.health().migrationVersion).toBe(36);
    const second = services.queue.claim(now + 15_000, true, toolId)!;
    expect(services.queue.beginArchive(id, first.attemptId, intent, now + 15_001)).toBeNull();
    expect(() => services.queue.beginArchive(id, second.attemptId, { ...intent, binding: "c".repeat(64) }, now + 15_001)).toThrow();
    expect(services.queue.beginArchive(id, second.attemptId, intent, now + 15_001)).toEqual({ ...write, mayWrite: false });
    const record = { state: "committed", inputHash: intent.inputHash, operationId: write.operationId, receipt: "ARCHIVE-30" };
    expect(services.queue.confirmArchive(id, first.attemptId, record, now + 15_001)).toBe(false);
    expect(() => services.queue.confirmArchive(id, second.attemptId, { ...record, inputHash: "wrong" }, now + 15_001)).toThrow();
    const failed: WorkflowRunSnapshot = { ...run, id: second.attemptId, status: "failed" };
    if (action === "cancel") {
      // 自动接手耗尽时，结果不明的写入也应保留人工核对入口。
      expect(services.queue.claim(now + 30_000, true, toolId)?.runId).toBe(id);
      expect(services.queue.claim(now + 45_000, true, toolId)).toBeNull();
    } else expect(services.queue.finish(id, second.attemptId, failed, now + 15_001)).toBe(true);
    const waiting = services.queue.get(id)!;
    expect(waiting).toMatchObject({ status: "waiting", waiting: { nodeId: "archive", recovery: { kind: "tool-reconciliation" } },
      error: { code: WORKFLOW_TOOL_RECONCILIATION_REQUIRED, details: { operationId: write.operationId } } });
    expect(services.queue.claim(now + 45_001, true, toolId)).toBeNull();
    expect(services.queue.renew(id, second.attemptId, now + 15_001)).toBe(false);
    expect(services.queue.finish(id, second.attemptId, failed, now + 15_001)).toBe(false);
    expect(services.queue.confirmArchive(id, second.attemptId, record, now + 15_001)).toBe(false);
    const recoveryId = waiting.waiting!.recovery!.id;
    if (action === "cancel") {
      expect(services.queue.cancel(id)).toMatchObject({ status: "cancelled", waiting: undefined,
        error: { details: { unconfirmedToolWrite: true, operationId: write.operationId } } });
      expect(() => services.queue.recover(id, recoveryId)).toThrow(/已失效/);
      expect(services.queue.claim(now + 45_002, true, toolId)).toBeNull();
      return;
    }
    services.storage.onModuleDestroy();
    services = openQueue(file, false, toolId);
    expect(services.queue.get(id)).toEqual(waiting);
    expect(() => services.queue.recover(id, recoveryId)).toThrow(/配置不可用/);
    services.storage.onModuleDestroy();
    services = openQueue(file, true, toolId);
    const otherJobs = Array.from({ length: 24 }, () => services.queue.enqueue({ workflow: createTestDraft(), mode: "draft" }));
    expect(() => services.queue.recover(id, recoveryId)).toThrow(/队列已满/);
    for (const job of otherJobs) services.queue.cancel(job.id);
    const recovered = services.queue.recover(id, recoveryId)!;
    expect(recovered).toMatchObject({ id, status: "queued" });
    expect(workflowRunReplayBlock(recovered)).toBeDefined();
    expect(services.queue.recover(id, recoveryId)).toEqual(recovered);
    // 重建一份只有 Workflow 表的 v35，已受理令牌和操作正文必须同时保留。
    services.storage.database.exec(`drop table evaluation_tasks; drop table evaluation_experiments;
      drop table evaluation_regression_versions; drop table evaluation_regression_sets; drop table evaluation_datasets;
      delete from schema_migrations where version = 36;`);
    services.storage.onModuleDestroy();
    services = openQueue(file, true, toolId);
    expect(services.queue.recover(id, recoveryId)).toEqual(recovered);
    expect(services.storage.health().migrationVersion).toBe(36);
    expect(services.storage.database.prepare("select count(*) from evaluation_experiments").pluck().get()).toBe(0);
    expect(services.storage.database.prepare("select suite_id,text from workflow_regressions where workflow_id=?").get(draft.id))
      .toEqual({ suite_id: "archive-suite", text: "合同归档回归用例" });
    expect(services.storage.database.pragma("foreign_key_check")).toEqual([]);
    const next = services.queue.claim(now + 15_002, true, toolId)!;
    expect(next.runId).toBe(id);
    expect(services.queue.beginArchive(id, next.attemptId, intent, now + 15_003)).toEqual({ ...write, mayWrite: false });
    expect(services.queue.confirmArchive(id, next.attemptId, record, now + 15_003)).toBe(true);
    expect(() => services.queue.confirmArchive(id, next.attemptId, { ...record, receipt: "overwrite" }, now + 15_003)).toThrow();
    expect(services.queue.beginArchive(id, next.attemptId, intent, now + 15_003)).toEqual({ ...write, mayWrite: false, receipt: "ARCHIVE-30" });
    expect(services.queue.cancel(id)).toMatchObject({ status: "cancelled", error: { code: "WORKFLOW_CANCELLED",
      details: { confirmedToolWrite: true, operationId: write.operationId } } });
    expect(services.queue.confirmArchive(id, next.attemptId, record, now + 15_003)).toBe(false);
    expect(services.runs.listEvents(id, 2)).toMatchObject([
      { id: 3, type: "run.waiting", recovery: { id: recoveryId } },
      { id: 4, status: "queued" }, { id: 5, status: "running" }, { id: 6, status: "cancelled" },
    ]);
  } finally {
    services.storage.onModuleDestroy();
    await rm(root, { recursive: true, force: true });
  }
});
