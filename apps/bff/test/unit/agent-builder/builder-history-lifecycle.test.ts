import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AgentBuilderService } from "../../../src/agent-builder/agent-builder.service.js";
import { AgentProfileRepository } from "../../../src/agents/agent-profile.repository.js";
import { AgentProfileService } from "../../../src/agents/agent-profile.service.js";
import { LocalStoreService } from "../../../src/storage/local-store.service.js";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
it("归档只读、可恢复删除、revision 冲突和重启保留原文；不删除已有卡片", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-builder-history-"));
  const store = new LocalStoreService({ filePath: join(root, "state.json") }); const db = new WorkflowDatabase({ workflowDatabasePath: ":memory:" });
  const skills = { listSkills: async () => [] }; const agents = new AgentProfileService(new AgentProfileRepository(store, db), skills);
  const service = new AgentBuilderService(store, agents, skills);
  try {
    const original = await agents.createAgent({ name: "翻译", description: "", systemPrompt: "翻译", skillIds: [] });
    let session = await service.create({ modelId: "qa", agentId: original.id });
    session = await service.lifecycle(session.id, session.revision, "archived");
    expect(await service.list()).toEqual([]); expect((await service.page({ lifecycle: "archived" })).items).toHaveLength(1);
    await expect(service.updatePlan(session.id, session.revision, session.plan)).rejects.toMatchObject({ code: "BUILDER_READ_ONLY" });
    await expect(service.apply(session.id, session.revision)).rejects.toMatchObject({ code: "BUILDER_READ_ONLY" });
    await expect(service.lifecycle(session.id, 0, "active")).rejects.toMatchObject({ code: "BUILDER_CONFLICT" });
    session = await service.lifecycle(session.id, session.revision, "deleted");
    await expect(service.get(session.id)).rejects.toMatchObject({ code: "BUILDER_NOT_FOUND" });
    expect(await agents.getAgent(original.id)).toEqual(original);
    session = await service.lifecycle(session.id, session.revision, "active");
    expect((await service.get(session.id)).plan).toEqual(session.plan); expect(await service.list()).toHaveLength(1);
    const restart = new AgentBuilderService(store, agents, skills); expect((await restart.get(session.id)).lifecycle).toBe("active");
  } finally { store.onModuleDestroy(); db.onModuleDestroy(); await rm(root, { recursive: true, force: true }); }
});

it("停用的搭建模式不会出现在会话列表，也不能继续执行", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-workflow-builder-"));
  const store = new LocalStoreService({ filePath: join(root, "state.json") });
  const db = new WorkflowDatabase({ workflowDatabasePath: ":memory:" });
  const skills = { listSkills: async () => [] };
  const agents = new AgentProfileService(new AgentProfileRepository(store, db), skills);
  try {
    const session = await new AgentBuilderService(store, agents, skills).create({ modelId: "qa", mode: "workflow" });
    await store.writeSection("agent-builder-sessions", [{ ...session, mode: "sop" }]);
    const restarted = new AgentBuilderService(store, agents, skills);
    expect(await restarted.list()).toEqual([]);
    await expect(restarted.get(session.id)).rejects.toMatchObject({ code: "BUILDER_INVALID" });
  } finally {
    store.onModuleDestroy();
    db.onModuleDestroy();
    await rm(root, { recursive: true, force: true });
  }
});
