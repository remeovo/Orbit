import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinNodeRegistry, DEFAULT_AGENT_CONFIGURATION, type AgentVersion, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { expect, it } from "vitest";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
import { SqliteWorkflowRunsRepository } from "../../../src/workflow-runs/sqlite-workflow-runs.repository.js";
import { WorkflowWorkerQueue } from "../../../src/workflow-runs/workflow-worker-queue.js";
import { createTestDraft } from "../workflows/test-fixtures.js";

function openQueue(workflowDatabasePath: string, enabled = true) {
  const storage = new WorkflowDatabase({ workflowDatabasePath });
  const runs = new SqliteWorkflowRunsRepository(storage);
  return { storage, runs, queue: new WorkflowWorkerQueue(storage, runs, enabled) };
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
    services.storage.database.exec("alter table workflow_worker_jobs drop column checkpoints_json; delete from schema_migrations where version=33");
    services.storage.onModuleDestroy();
    services = openQueue(file);
    expect(services.storage.health().migrationVersion).toBe(33);
    expect(services.queue.renew(run.id, first.attemptId, now + 1)).toBe(true);
    const lease = services.queue.claim(now + 15_001)!;
    expect(lease.runId).toBe(run.id);
    expect(lease.checkpoints).toBeUndefined();
  } finally {
    services.storage.onModuleDestroy();
    await rm(root, { recursive: true, force: true });
  }
});
