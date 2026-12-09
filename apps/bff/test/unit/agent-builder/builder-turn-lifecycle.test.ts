import { builderProfile } from "../../fixtures/builder-profile.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentBuilderEvent, AgentBuilderSession, AgentBuilderTurnInput } from "@orbit/runtime-contracts";
import { AgentBuilderService } from "../../../src/agent-builder/agent-builder.service.js";
import { AgentProfileRepository } from "../../../src/agents/agent-profile.repository.js";
import { AgentProfileService } from "../../../src/agents/agent-profile.service.js";
import { AgentProxyService } from "../../../src/runtime-connection/agent-proxy.service.js";
import { LocalStoreService } from "../../../src/storage/local-store.service.js";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { vi.useRealTimers(); for (const close of cleanup.splice(0)) await close(); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "orbit-builder-turn-"));
  const store = new LocalStoreService({ filePath: join(root, "state.json") });
  const database = new WorkflowDatabase({ workflowDatabasePath: ":memory:" });
  cleanup.push(async () => { database.onModuleDestroy(); store.onModuleDestroy(); await rm(root, { recursive: true, force: true }); });
  let complete!: () => void;
  let fail = false;
  const progress = { generation: { calls: 1, completedCalls: 0, knownUsageCalls: 0 }, summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 4200, contextWindowTokens: 16000 };
  const finishedProgress = { ...progress, generation: { calls: 1, completedCalls: 1, knownUsageCalls: 1, inputTokens: 8, outputTokens: 4 } };
  const calls: AgentBuilderTurnInput[] = [];
  const proxy = new AgentProxyService({ agentBaseUrl: "http://127.0.0.1:9999", fetchImpl: async (url, init) => {
    if (String(url).endsWith("/model-connections")) return Response.json({ connections: [{ reference: "qa", name: "QA" }, { reference: "other", name: "Other" }] });
    const input: AgentBuilderTurnInput = JSON.parse(String(init?.body)); calls.push(input);
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "profile", profile: builderProfile }) + "\n"));
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "progress", progress }) + "\n"));
      complete = () => {
        if (!fail) controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "progress", progress: finishedProgress }) + "\n"));
        const event = fail ? { type: "error", message: "模型失败 credential-secret" } : { type: "result", result: { text: "已设计", progress: finishedProgress, plan: { ...input.plan, name: "翻译" }, operations: [], profile: builderProfile, skillVersion: "agent-authoring@1.1.0", contextSnapshot: { sessionRevision: input.sessionRevision, memoryRevision: 0, includedMessageIds: input.history.map(m => m.id), estimatedInputTokens: 100, inputBudgetTokens: 8000, contextWindowTokens: 16000, outputReserveTokens: 4000, toolReserveTokens: 4000, estimator: "tokenx-1.3-margin-20pct", summaryCalls: 0 } } };
        controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n")); controller.close();
      };
      init?.signal?.addEventListener("abort", () => controller.error(init.signal!.reason), { once: true });
    } }));
  } });
  const skills = { listSkills: async () => [] };
  const make = (sessionStore = store) => new AgentBuilderService(sessionStore, new AgentProfileService(new AgentProfileRepository(sessionStore, database), skills), skills, proxy);
  const service = make();
  const session = await service.create({ modelId: "qa" });
  const payload = { revision: session.revision, modelId: "qa", message: "设计翻译", turnId: "one" };
  const events: AgentBuilderEvent[] = [];
  const send = (body = payload, signal = new AbortController().signal) => service.turn(session.id, body, e => events.push(e), signal);
  const reopen = () => {
    store.onModuleDestroy();
    const reopened = new LocalStoreService({ filePath: join(root, "state.json") });
    cleanup.unshift(async () => { reopened.onModuleDestroy(); });
    return make(reopened);
  };
  return { service, agents: new AgentProfileService(new AgentProfileRepository(store, database), skills), make, reopen, store, session, payload, events, calls, progress, finishedProgress, send, release: () => complete(), fail: () => { fail = true; } };
}
function authority(session: AgentBuilderSession) {
  const { turns, ...state } = session;
  return state;
}
it("运行中可查询，成功与方案同 revision 提交，重复请求不再调用模型且模型变化视为冲突", async () => {
  const qa = await fixture();
  const pending = qa.send();
  await vi.waitFor(() => expect(qa.calls).toHaveLength(1));
  expect(await qa.service.getTurn(qa.session.id, "one")).toMatchObject({ status: "running", baseRevision: 0 });
  await vi.waitFor(async () => expect((await qa.service.getTurn(qa.session.id, "one")).progress).toEqual(qa.progress));
  expect(authority(await qa.service.get(qa.session.id))).toEqual(authority(qa.session));
  await expect(qa.send()).rejects.toMatchObject({ code: "BUILDER_BUSY" });
  qa.release(); await pending;
  const saved = await qa.service.get(qa.session.id);
  expect(saved.revision).toBe(1); expect(saved.messages).toHaveLength(2);
  expect(await qa.service.getTurn(saved.id, "one")).toMatchObject({ status: "succeeded", endReason: "completed", progress: qa.finishedProgress, committedRevision: 1, modelId: "qa" });
  await qa.send(); expect(qa.calls).toHaveLength(1);
  await expect(qa.send({ ...qa.payload, modelId: "other" })).rejects.toMatchObject({ code: "BUILDER_CONFLICT" });
  expect(qa.events.at(-1)?.type).toBe("session");
});
it("失败记录不含上游敏感正文，同 ID 不重新收费，新 ID 可以有意重试", async () => {
  const qa = await fixture(); qa.fail();
  const pending = qa.send(); const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(qa.calls).toHaveLength(1)); qa.release(); await rejected;
  const turn = await qa.service.getTurn(qa.session.id, "one");
  expect(turn).toMatchObject({ status: "failed", endReason: "model_failed", progress: qa.progress, error: { code: "BUILDER_MODEL_FAILED" } });
  expect(JSON.stringify(turn)).not.toContain("credential-secret");
  expect(authority(await qa.service.get(qa.session.id))).toEqual(authority(qa.session));
  await expect(qa.send()).rejects.toMatchObject({ code: "BUILDER_TURN_FINISHED" }); expect(qa.calls).toHaveLength(1);
  const retry = qa.send({ ...qa.payload, turnId: "two" }); const retryRejected = expect(retry).rejects.toThrow();
  await vi.waitFor(() => expect(qa.calls).toHaveLength(2)); qa.release(); await retryRejected;
});
it("显式停止与重复停止可查询，取消不能提交候选，已成功结果不可回滚", async () => {
  const qa = await fixture(); const pending = qa.send(); const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(qa.calls).toHaveLength(1));
  await qa.service.cancelTurn(qa.session.id, "one"); await rejected;
  expect(await qa.service.cancelTurn(qa.session.id, "one")).toMatchObject({ status: "cancelled", endReason: "cancelled", progress: qa.progress });
  expect(authority(await qa.service.get(qa.session.id))).toEqual(authority(qa.session));
  const success = qa.send({ ...qa.payload, turnId: "two" });
  await vi.waitFor(() => expect(qa.calls).toHaveLength(2)); qa.release(); await success;
  expect(await qa.service.cancelTurn(qa.session.id, "two")).toMatchObject({ status: "succeeded" });
  expect((await qa.service.get(qa.session.id)).messages).toHaveLength(2);
});
it("客户端断线和总时限分别记为取消与超时，均保留原方案", async () => {
  const qa = await fixture(); const controller = new AbortController();
  const pending = qa.send(qa.payload, controller.signal); const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(qa.calls).toHaveLength(1)); controller.abort(); await rejected;
  expect(await qa.service.getTurn(qa.session.id, "one")).toMatchObject({ status: "cancelled", endReason: "cancelled", progress: qa.progress });
  vi.useFakeTimers();
  const timed = qa.send({ ...qa.payload, turnId: "timeout" }); const timedRejected = expect(timed).rejects.toThrow();
  await vi.waitFor(() => expect(qa.calls).toHaveLength(2));
  await vi.advanceTimersByTimeAsync(60_001); await timedRejected; vi.useRealTimers();
  expect(await qa.service.getTurn(qa.session.id, "timeout")).toMatchObject({ status: "failed", endReason: "timeout", progress: qa.progress, error: { code: "BUILDER_TIMEOUT" } });
  expect(authority(await qa.service.get(qa.session.id))).toEqual(authority(qa.session));
});
it("重开服务后遗留回合标为中断，旧执行的迟到结果不能覆盖状态或方案", async () => {
  const qa = await fixture(); const pending = qa.send(); const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(qa.calls).toHaveLength(1));
  const restarted = qa.reopen();
  expect(await restarted.getTurn(qa.session.id, "one")).toMatchObject({ status: "interrupted", endReason: "interrupted", progress: qa.progress });
  qa.release(); await rejected;
  expect(await restarted.getTurn(qa.session.id, "one")).toMatchObject({ status: "interrupted", endReason: "interrupted", progress: qa.progress });
  expect(authority(await restarted.get(qa.session.id))).toEqual(authority(qa.session));
});
it("保存失败记录明确原因并保留候选前的权威状态，旧会话没有 turns 也可继续", async () => {
  const qa = await fixture(); const pending = qa.send(); const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(qa.calls).toHaveLength(1));
  const update = qa.store.updateSection.bind(qa.store);
  let failed = false;
  vi.spyOn(qa.store, "updateSection").mockImplementation(async (key, fallback, callback) => update(key, fallback, value => {
    const candidate = callback(value);
    if (!failed && JSON.stringify(candidate).includes('"status":"succeeded"')) { failed = true; throw new Error("disk write failed credential-secret"); }
    return candidate;
  }));
  qa.release(); await rejected;
  expect(await qa.service.getTurn(qa.session.id, "one")).toMatchObject({ status: "failed", error: { code: "BUILDER_SAVE_FAILED" } });
  expect(authority(await qa.service.get(qa.session.id))).toEqual(authority(qa.session));
  expect(JSON.stringify(await qa.service.getTurn(qa.session.id, "one"))).not.toContain("credential-secret");
});
it("成功提交后的回传失败不能改写终态，重发直接读取已提交结果", async () => {
  const qa = await fixture();
  const pending = qa.service.turn(qa.session.id, qa.payload, event => {
    if (event.type === "session") throw new Error("connection closed after commit");
  }, new AbortController().signal);
  const rejected = expect(pending).rejects.toThrow("connection closed");
  await vi.waitFor(() => expect(qa.calls).toHaveLength(1)); qa.release(); await rejected;
  expect(await qa.service.getTurn(qa.session.id, "one")).toMatchObject({ status: "succeeded", committedRevision: 1 });
  await qa.send(); expect(qa.calls).toHaveLength(1);
  expect((await qa.service.get(qa.session.id)).messages).toHaveLength(2);
});
it("会话隔离与消息 ID 冲突检查不影响另一个回合", async () => {
  const qa = await fixture(); const pending = qa.send();
  await vi.waitFor(() => expect(qa.calls).toHaveLength(1));
  const second = await qa.service.create({ modelId: "qa" });
  await expect(qa.service.getTurn(second.id, "one")).rejects.toMatchObject({ code: "BUILDER_TURN_NOT_FOUND" });
  await expect(qa.service.cancelTurn(second.id, "one")).rejects.toMatchObject({ code: "BUILDER_TURN_NOT_FOUND" });
  expect(await qa.service.getTurn(qa.session.id, "one")).toMatchObject({ status: "running" });
  qa.release(); await pending;
  const current = await qa.service.get(qa.session.id);
  await expect(qa.send({ ...qa.payload, revision: current.revision, turnId: "one-reply", message: "已设计" })).rejects.toMatchObject({ code: "BUILDER_CONFLICT" });
  expect(qa.calls).toHaveLength(1); expect((await qa.service.get(second.id)).messages).toHaveLength(0);
});
it("目录读取不响应取消时也立即释放回合，迟到目录不能触发模型", async () => {
  const qa = await fixture();
  // 模型目录是只读依赖；模拟上游忽略 AbortSignal。
  let release!: () => void;
  const skills = { listSkills: () => new Promise<never[]>(resolve => { release = () => resolve([]); }) };
  const service = new AgentBuilderService(qa.store, qa.agents, skills);
  const pending = service.turn(qa.session.id, qa.payload, () => {}, new AbortController().signal);
  const rejected = expect(pending).rejects.toMatchObject({ code: "BUILDER_CANCELLED" });
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  await service.cancelTurn(qa.session.id, "one"); await rejected; release();
  expect(await service.getTurn(qa.session.id, "one")).toMatchObject({ status: "cancelled", endReason: "cancelled" });
  expect((await service.getTurn(qa.session.id, "one")).progress).toBeUndefined();
  expect(qa.calls).toHaveLength(0);
});
it("统计持久化失败明确报告保存失败，保留上次已落盘统计且不提交候选", async () => {
  const qa = await fixture(); const pending = qa.send();
  const rejected = expect(pending).rejects.toMatchObject({ code: "BUILDER_SAVE_FAILED" });
  await vi.waitFor(async () => expect((await qa.service.getTurn(qa.session.id, "one")).progress).toEqual(qa.progress));
  const update = qa.store.updateSection.bind(qa.store); let failed = false;
  vi.spyOn(qa.store, "updateSection").mockImplementation(async (key, fallback, callback) => update(key, fallback, value => {
    const candidate = callback(value);
    if (!failed && JSON.stringify(candidate).includes('"knownUsageCalls":1')) { failed = true; throw new Error("disk full credential-secret"); }
    return candidate;
  }));
  qa.release(); await rejected;
  const turn = await qa.service.getTurn(qa.session.id, "one");
  expect(turn).toMatchObject({ status: "failed", endReason: "save_failed", progress: qa.progress });
  expect(JSON.stringify(turn)).not.toContain("credential-secret");
  expect(authority(await qa.service.get(qa.session.id))).toEqual(authority(qa.session));
});
