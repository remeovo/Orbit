import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentBuilderSession, AgentBuilderTurnInput, BuilderProfile } from "@orbit/runtime-contracts";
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
  const root = await mkdtemp(join(tmpdir(), "orbit-builder-profile-"));
  const store = new LocalStoreService({ filePath: join(root, "state.json") });
  const db = new WorkflowDatabase({ workflowDatabasePath: ":memory:" });
  cleanup.push(async () => { db.onModuleDestroy(); store.onModuleDestroy(); await rm(root, { recursive: true, force: true }); });
  let profile: BuilderProfile = structuredClone(builderProfile);
  let mode: "normal" | "missing" | "duplicate" | "mismatch" | "skill-label" | "early-text" = "normal";
  let hold: (() => Promise<void>) | undefined;
  const calls: AgentBuilderTurnInput[] = [];
  let generated = 0;
  const proxy = new AgentProxyService({ agentBaseUrl: "http://127.0.0.1:9999", fetchImpl: async (url, init) => {
    if (String(url).endsWith("/model-connections")) return Response.json({ connections: [{ reference: "qa", name: "QA" }] });
    if (String(url).endsWith("/agent-builder/profile")) { await hold?.(); return Response.json(profile); }
    const input: AgentBuilderTurnInput = JSON.parse(String(init?.body)); calls.push(input);
    const events: unknown[] = [];
    if (mode === "early-text") events.push({ type: "text", delta: "错误的先发文本" });
    if (mode !== "missing") events.push({ type: "profile", profile });
    if (mode === "duplicate") events.push({ type: "profile", profile });
    if (input.requireProfileReview || (input.expectedProfile && JSON.stringify(input.expectedProfile) !== JSON.stringify(profile))) {
      events.push({ type: "error", code: "BUILDER_PROFILE_CHANGED", message: "版本需要确认" });
    } else {
      generated++;
      events.push({ type: "result", result: { text: "方案已保存", plan: input.plan, operations: [], memory: input.memory, profile: mode === "mismatch" ? builderProfile : profile, skillVersion: mode === "skill-label" ? "agent-authoring@9.9.9" : `agent-authoring@${profile.skill.version}`,
        contextSnapshot: { sessionRevision: input.sessionRevision, memoryRevision: input.memory?.revision ?? 0, coveredThroughMessageId: input.memory?.coveredThroughMessageId, includedMessageIds: input.history.map(m => m.id), estimatedInputTokens: 100, inputBudgetTokens: 8000, contextWindowTokens: 16000, outputReserveTokens: 4000, toolReserveTokens: 4000, estimator: "tokenx-1.3-margin-20pct", summaryCalls: 0 },
      } });
    }
    return new Response(events.map(event => JSON.stringify(event) + "\n").join(""));
  } });
  const skills = { listSkills: async () => [] };
  const make = () => new AgentBuilderService(store, new AgentProfileService(new AgentProfileRepository(store, db), skills), skills, proxy);
  const service = make();
  const session = await service.create({ modelId: "qa" });
  const send = async (turnId: string) => { const current = await service.get(session.id); await service.turn(current.id, { revision: current.revision, modelId: "qa", message: "保留当前方案", turnId }, () => {}, new AbortController().signal); return service.get(session.id); };
  return { service, store, make, session, calls, send, generated: () => generated,
    drift: () => { profile = { ...profile, skill: { ...profile.skill, contentHash: "d".repeat(64) }, fingerprint: "e".repeat(64) }; return profile; },
    mode: (next: typeof mode) => { mode = next; }, hold: (next: typeof hold) => { hold = next; } };
}
it("新会话在成功时固定真实版本，历史/回合/Session 一致且重开保留", async () => {
  const qa = await fixture(); const saved = await qa.send("t1");
  expect(qa.calls[0]?.expectedProfile).toBeUndefined(); expect(qa.calls[0]?.requireProfileReview).toBe(false);
  expect(saved.profile).toEqual(builderProfile); expect(saved.messages[1]?.profile).toEqual(saved.profile);
  expect(saved.turns?.[0]?.profile).toEqual(saved.profile);
  expect((await qa.make().get(saved.id)).profile).toEqual(saved.profile);
  await qa.send("t2"); expect(qa.calls[1]?.expectedProfile).toEqual(builderProfile);
});
it("同版本正文变更暂停，明确采用后继续；历史版本、原方案和记忆不改写", async () => {
  const qa = await fixture(); await qa.send("t1");
  await qa.store.updateSection<AgentBuilderSession[]>("agent-builder-sessions", [], sessions => sessions.map(session => ({ ...session, memory: { revision: 1, basedOnSessionRevision: 1, coveredThroughMessageId: "t1-reply", summary: "保留原职责。", confirmedConstraints: [], openQuestions: [] } })));
  const before = await qa.service.get(qa.session.id); const next = qa.drift();
  await expect(qa.send("t2")).rejects.toMatchObject({ code: "BUILDER_PROFILE_CHANGED" });
  expect(qa.generated()).toBe(1);
  const paused = await qa.service.get(before.id);
  expect(paused.profile).toEqual(before.profile); expect(paused.plan).toEqual(before.plan); expect(paused.messages).toEqual(before.messages);
  expect(paused.turns?.at(-1)).toMatchObject({ status: "failed", profile: next, error: { code: "BUILDER_PROFILE_CHANGED" } });
  await expect(qa.service.adoptProfile(before.id, before.revision, before.profile!.fingerprint)).rejects.toMatchObject({ code: "BUILDER_PROFILE_CHANGED" });
  const adopted = await qa.service.adoptProfile(before.id, before.revision, next.fingerprint);
  expect(adopted.revision).toBe(before.revision + 1); expect(adopted.profileChanges).toEqual([{ at: expect.any(Number), revision: adopted.revision, previous: before.profile, next }]);
  expect(adopted.messages).toEqual(before.messages); expect(adopted.memory).toEqual(before.memory); expect(adopted.plan).toEqual(before.plan);
  expect(await qa.service.adoptProfile(before.id, adopted.revision, next.fingerprint)).toEqual(adopted);
  const saved = await qa.send("t3"); expect(qa.generated()).toBe(2);
  expect(saved.messages[1]?.profile).toEqual(builderProfile); expect(saved.messages.at(-1)?.profile).toEqual(next);
  expect(saved.turns?.at(-1)?.profile).toEqual(next);
});
it("旧成功历史没有版本时必须确认，不能把未知版本追认成新版本", async () => {
  const qa = await fixture(); const saved = await qa.send("old");
  await qa.store.updateSection<AgentBuilderSession[]>("agent-builder-sessions", [], sessions => sessions.map(item => ({ ...item, profile: undefined, messages: item.messages.map(message => ({ ...message, profile: undefined })) })));
  await expect(qa.send("needs-review")).rejects.toMatchObject({ code: "BUILDER_PROFILE_CHANGED" });
  expect(qa.calls.at(-1)?.requireProfileReview).toBe(true); expect(qa.generated()).toBe(1);
  const adopted = await qa.service.adoptProfile(saved.id, saved.revision, builderProfile.fingerprint);
  expect(adopted.messages.every(message => !message.profile)).toBe(true);
  expect(adopted.profileChanges?.[0]?.previous).toBeUndefined(); await qa.send("reviewed");
});
it.each(["missing", "duplicate", "mismatch", "skill-label", "early-text"] as const)("%s 版本协议异常不能提交候选", async mode => {
  const qa = await fixture(); qa.drift(); qa.mode(mode);
  await expect(qa.send("invalid")).rejects.toMatchObject({ code: "BUILDER_PROFILE_INVALID" });
  const saved = await qa.service.get(qa.session.id);
  expect(saved.profile).toBeUndefined(); expect(saved.messages).toEqual([]); expect(saved.revision).toBe(0); expect(saved.plan).toEqual(qa.session.plan);
});
it("采用操作遵循 revision 与并发锁；版本目录不调用模型", async () => {
  const qa = await fixture(); expect(await qa.service.profile()).toEqual(builderProfile); expect(qa.generated()).toBe(0);
  await expect(qa.service.adoptProfile(qa.session.id, 999, builderProfile.fingerprint)).rejects.toMatchObject({ code: "BUILDER_CONFLICT" });
  let release!: () => void; qa.hold(() => new Promise(resolve => { release = resolve; }));
  const pending = qa.service.adoptProfile(qa.session.id, 0, builderProfile.fingerprint);
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  await expect(qa.send("busy")).rejects.toMatchObject({ code: "BUILDER_BUSY" });
  release(); await pending; expect(qa.generated()).toBe(0);
});
