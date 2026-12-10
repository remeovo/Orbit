import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { AgentBuilderService } from "../../../src/agent-builder/agent-builder.service.js";
import { AgentProfileRepository } from "../../../src/agents/agent-profile.repository.js";
import { AgentProfileService } from "../../../src/agents/agent-profile.service.js";
import { LocalStoreService } from "../../../src/storage/local-store.service.js";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
import type { AgentBuilderSession } from "@orbit/runtime-contracts";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "orbit-undo-")); const store = new LocalStoreService({ filePath: join(root, "state.json") });
  const db = new WorkflowDatabase({ workflowDatabasePath: ":memory:" });
  cleanup.push(async () => { db.onModuleDestroy(); store.onModuleDestroy(); await rm(root, { recursive: true, force: true }); });
  const skills = { listSkills: vi.fn(async () => []) };
  const agents = new AgentProfileService(new AgentProfileRepository(store, db), skills);
  const make = () => new AgentBuilderService(store, agents, skills);
  const service = make(); const session = await service.create({ modelId: "qa" });
  return { service, session, store, agents, make, skills };
}
it("人工方案逐次撤销恢复字段和原来源，增加修订且不删除审计", async () => {
  const qa = await fixture();
  const one = await qa.service.updatePlan(qa.session.id, 0, { ...qa.session.plan, name: "翻译", systemPrompt: "翻译英文" });
  const two = await qa.service.updatePlan(one.id, one.revision, { ...one.plan, preferences: "正式" });
  expect(two.planChanges).toHaveLength(2);
  const restored = await qa.service.undoPlan(two.id, two.revision, two.planChanges!.at(-1)!.id);
  expect(restored.plan).toEqual(one.plan); expect(restored.planSources).toEqual(one.planSources); expect(restored.revision).toBe(3);
  expect(restored.planChanges?.at(-1)).toMatchObject({ kind: "undo", revertedChangeId: two.planChanges!.at(-1)!.id, before: two.plan, after: one.plan });
  const empty = await qa.service.undoPlan(restored.id, restored.revision, one.planChanges![0]!.id);
  expect(empty.plan).toEqual(qa.session.plan); expect(empty.planSources).toEqual({}); expect(empty.planChanges).toHaveLength(4);
  expect((await qa.make().get(empty.id)).planChanges).toEqual(empty.planChanges);
  await expect(qa.service.undoPlan(empty.id, empty.revision, one.planChanges![0]!.id)).rejects.toMatchObject({ code: "BUILDER_UNDO_UNAVAILABLE" });
});
it("应用不改变可撤销范围，撤销不写回卡片，保留消息/记忆/版本", async () => {
  const qa = await fixture();
  const first = await qa.service.updatePlan(qa.session.id, 0, { ...qa.session.plan, name: "翻译", systemPrompt: "翻译英文" });
  const applied = await qa.service.apply(first.id, first.revision);
  const second = await qa.service.updatePlan(first.id, applied.revision, { ...first.plan, name: "新名" });
  const changedCard = await qa.service.apply(first.id, second.revision);
  const restored = await qa.service.undoPlan(first.id, changedCard.revision, second.planChanges!.at(-1)!.id);
  expect(restored.plan.name).toBe("翻译"); expect((await qa.agents.getAgent(first.agentId))?.name).toBe("新名");
  expect(restored.appliedPlan).toEqual(changedCard.appliedPlan); expect(restored.agentRevision).toBe(changedCard.agentRevision);
  expect(restored.messages).toEqual(changedCard.messages); expect(restored.memory).toEqual(changedCard.memory); expect(restored.profile).toEqual(changedCard.profile);
});
it("过时 revision、非最新修改、其他会话 ID 和运行中均不能撤销", async () => {
  const qa = await fixture(); const one = await qa.service.updatePlan(qa.session.id, 0, { ...qa.session.plan, name: "一" });
  const two = await qa.service.updatePlan(one.id, one.revision, { ...one.plan, name: "二" });
  await expect(qa.service.undoPlan(two.id, one.revision, two.planChanges!.at(-1)!.id)).rejects.toMatchObject({ code: "BUILDER_CONFLICT" });
  await expect(qa.service.undoPlan(two.id, two.revision, one.planChanges![0]!.id)).rejects.toMatchObject({ code: "BUILDER_UNDO_UNAVAILABLE" });
  const other = await qa.service.create({ modelId: "qa" }); await expect(qa.service.undoPlan(other.id, 0, two.planChanges!.at(-1)!.id)).rejects.toMatchObject({ code: "BUILDER_UNDO_UNAVAILABLE" });
  await qa.store.updateSection<AgentBuilderSession[]>("agent-builder-sessions", [], sessions => sessions.map(session => session.id !== two.id ? session : { ...session, turns: [{ id: "running", sessionId: two.id, modelId: "qa", requestFingerprint: "a".repeat(64), baseRevision: two.revision, status: "running", startedAt: Date.now() }] }));
  await expect(qa.service.undoPlan(two.id, two.revision, two.planChanges!.at(-1)!.id)).rejects.toMatchObject({ code: "BUILDER_BUSY" });
});
it("空保存没有撤销记录，旧数据不补造；验证或保存失败不产生半条记录", async () => {
  const qa = await fixture(); const unchanged = await qa.service.updatePlan(qa.session.id, 0, qa.session.plan);
  expect(unchanged.planChanges ?? []).toEqual([]);
  const saved = await qa.service.updatePlan(unchanged.id, unchanged.revision, { ...unchanged.plan, name: "翻译" });
  const before = await qa.service.get(saved.id);
  vi.spyOn(qa.store, "updateSection").mockRejectedValueOnce(new Error("disk failed"));
  await expect(qa.service.undoPlan(saved.id, saved.revision, saved.planChanges![0]!.id)).rejects.toThrow();
  expect(await qa.service.get(saved.id)).toEqual(before);
  await qa.store.updateSection<AgentBuilderSession[]>("agent-builder-sessions", [], sessions => sessions.map(session => ({ ...session, planChanges: undefined })));
  await expect(qa.service.undoPlan(saved.id, saved.revision, "plan-r1")).rejects.toMatchObject({ code: "BUILDER_UNDO_UNAVAILABLE" });
});
