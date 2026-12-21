import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { AgentBuilderOperation, AgentBuilderSession, AgentBuilderTurnInput } from "@orbit/runtime-contracts";
import { builderProfile } from "../../fixtures/builder-profile.js";
import { AgentBuilderService } from "../../../src/agent-builder/agent-builder.service.js";
import { AgentProfileRepository } from "../../../src/agents/agent-profile.repository.js";
import { AgentProfileService } from "../../../src/agents/agent-profile.service.js";
import { AgentProxyService } from "../../../src/runtime-connection/agent-proxy.service.js";
import { LocalStoreService } from "../../../src/storage/local-store.service.js";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "orbit-sources-")); const path = join(root, "state.json");
  let store = new LocalStoreService({ filePath: path });
  const db = new WorkflowDatabase({ workflowDatabasePath: ":memory:" });
  cleanup.push(async () => { db.onModuleDestroy(); store.onModuleDestroy(); await rm(root, { recursive: true, force: true }); });
  const state = { cite: true, badQuote: false, foreign: false, fail: false, cancel: false, changed: true, finalOnly: false };
  const inputs: AgentBuilderTurnInput[] = [];
  const request = new AbortController();
  const skills = { listSkills: async () => [] };
  const proxy = new AgentProxyService({ agentBaseUrl: "http://127.0.0.1:9999", fetchImpl: async (url, init) => {
    if (String(url).endsWith("/model-connections")) return Response.json({ connections: [{ reference: "qa", name: "QA" }] });
    const input: AgentBuilderTurnInput = JSON.parse(String(init?.body)); inputs.push(input);
    const operation: AgentBuilderOperation = { tool: "update_agent_plan", status: "succeeded", detail: "调整偏好", fields: state.changed ? ["preferences"] : [], call: { callId: `call-${input.turnId}`, turnId: input.turnId, index: 1, startedAt: 10, finishedAt: 11, durationMs: 1, effect: "candidate" },
      ...(state.cite && state.changed ? { requirements: [{ field: "preferences", messageId: state.foreign ? "foreign" : input.turnId, quote: state.badQuote ? "并未说过" : "简洁中文" }] } : {}) };
    const events = [{ type: "profile", profile: builderProfile }, ...(!state.finalOnly ? [{ type: "operation", operation }] : []), state.fail ? { type: "error", code: "BUILDER_MODEL_FAILED", message: "后续失败" } : { type: "result", result: { text: "已调整", plan: { ...input.plan, ...(state.changed ? { preferences: input.plan.preferences === "简洁中文" ? "正式中文" : "简洁中文" } : {}) }, operations: [operation], profile: builderProfile, skillVersion: "agent-authoring@1.1.0",
      contextSnapshot: { sessionRevision: input.sessionRevision, memoryRevision: 0, includedMessageIds: input.history.map(m => m.id), estimatedInputTokens: 100, inputBudgetTokens: 8000, contextWindowTokens: 16000, outputReserveTokens: 4000, toolReserveTokens: 4000, estimator: "tokenx-1.3-margin-20pct", summaryCalls: 0 },
    } }];
    if (state.cancel) request.abort();
    return new Response(events.map(event => JSON.stringify(event) + "\n").join(""));
  } });
  const make = () => new AgentBuilderService(store, new AgentProfileService(new AgentProfileRepository(store, db), skills), skills, proxy);
  let service = make(); const session = await service.create({ modelId: "qa" });
  const send = async (turnId: string) => { const current = await service.get(session.id); await service.turn(current.id, { revision: current.revision, modelId: "qa", message: "偏好使用简洁中文", turnId }, () => {}, request.signal); return service.get(session.id); };
  return { state, inputs, session, send, store, get service() { return service; }, reopen() { store.onModuleDestroy(); store = new LocalStoreService({ filePath: path }); service = make(); return service; } };
}
it("多轮 AI/人工交替编辑、无效变更、应用与重开都保留正确来源", async () => {
  const qa = await fixture(); let saved = await qa.send("t1");
  expect(saved.planSources?.preferences).toMatchObject({ kind: "ai", turnId: "t1", callId: "call-t1", requirement: { messageId: "t1", quote: "简洁中文" }, revision: 1 });
  expect(saved.messages[1]?.planSourcesAfter).toEqual(saved.planSources);
  saved = await qa.service.updatePlan(saved.id, saved.revision, { ...saved.plan, name: "人工名称", preferences: "人工偏好", systemPrompt: "翻译" });
  expect(saved.planSources?.name).toMatchObject({ kind: "manual", revision: 2 }); expect(saved.planSources?.preferences?.kind).toBe("manual");
  qa.state.cite = false; saved = await qa.send("t2");
  expect(qa.inputs[1]?.planSources?.preferences?.kind).toBe("manual");
  expect(saved.planSources?.name).toMatchObject({ kind: "manual", revision: 2 });
  expect(saved.planSources?.preferences).toMatchObject({ kind: "ai", turnId: "t2", revision: 3 }); expect(saved.planSources?.preferences).not.toHaveProperty("requirement");
  expect(saved.messages[1]?.planSourcesAfter?.preferences).toHaveProperty("requirement");
  expect(saved.messages[3]?.planSourcesBefore?.preferences?.kind).toBe("manual");
  qa.state.changed = false; const sources = structuredClone(saved.planSources); saved = await qa.send("t3"); expect(saved.planSources).toEqual(sources);
  saved = await qa.service.apply(saved.id, saved.revision); expect(saved.planSources).toEqual(sources);
  expect((await qa.reopen().get(saved.id)).planSources).toEqual(sources);
  const second = await qa.service.create({ modelId: "qa", agentId: saved.agentId });
  expect(second.planSources?.name?.kind).toBe("existing"); expect(second.planSources?.preferences?.kind).toBe("existing");
});
it.each(["badQuote", "foreign", "fail", "cancel"] as const)("%s 不提交候选或来源，原方案和成功历史保持", async failure => {
  const qa = await fixture(); const before = await qa.send("t1"); qa.state[failure] = true;
  const failed = expect(qa.send("t2")).rejects.toMatchObject({ code: failure === "badQuote" || failure === "foreign" ? "BUILDER_SOURCE_INVALID" : failure === "cancel" ? "BUILDER_CANCELLED" : "BUILDER_MODEL_FAILED" });
  await failed;
  const saved = await qa.service.get(before.id); expect(saved.planSources).toEqual(before.planSources); expect(saved.plan).toEqual(before.plan); expect(saved.messages).toEqual(before.messages); expect(saved.revision).toBe(before.revision);
});
it("旧会话来源未知不补造，客户端也不能把来源塞进人工方案", async () => {
  const qa = await fixture(); const before = await qa.send("t1");
  await qa.store.updateSection<AgentBuilderSession[]>("agent-builder-sessions", [], sessions => sessions.map(session => ({ ...session, planSources: undefined })));
  const old = await qa.service.get(before.id); expect(old.planSources).toBeUndefined();
  await expect(qa.service.updatePlan(old.id, old.revision, { ...old.plan, planSources: { preferences: { kind: "manual" } } })).rejects.toMatchObject({ code: "BUILDER_INVALID" });
  const updated = await qa.service.updatePlan(old.id, old.revision, { ...old.plan, name: "人工更新" });
  expect(Object.keys(updated.planSources!)).toEqual(["name"]); expect(updated.planSources?.name?.kind).toBe("manual");
});
it("AI 修改可撤销且保留工具/消息历史，下一轮按恢复后的方案和来源运行", async () => {
  const qa = await fixture(); const saved = await qa.send("t1");
  expect(saved.planChanges?.[0]).toMatchObject({ kind: "ai", turnId: "t1", before: qa.session.plan, after: saved.plan });
  const undo = await qa.service.undoPlan(saved.id, saved.revision, saved.planChanges![0]!.id);
  expect(undo.plan).toEqual(qa.session.plan); expect(undo.messages).toEqual(saved.messages); expect(undo.turns).toEqual(saved.turns); expect(undo.operations).toEqual(saved.operations); expect(undo.profile).toEqual(saved.profile);
  expect(undo.planSources).toEqual(qa.session.planSources);
  const next = await qa.send("t2"); expect(qa.inputs.at(-1)?.plan).toEqual(qa.session.plan); expect(qa.inputs.at(-1)?.planSources).toEqual(qa.session.planSources);
  expect(next.planChanges).toHaveLength(3); expect(next.planChanges?.at(-1)?.revision).toBe(3);
});
