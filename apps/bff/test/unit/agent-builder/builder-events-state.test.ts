import { builderProfile } from "../../fixtures/builder-profile.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentBuilderEvent, AgentBuilderOperation, AgentBuilderTurnInput } from "@orbit/runtime-contracts";
import { AgentBuilderService } from "../../../src/agent-builder/agent-builder.service.js";
import { AgentProfileRepository } from "../../../src/agents/agent-profile.repository.js";
import { AgentProfileService } from "../../../src/agents/agent-profile.service.js";
import { AgentProxyService } from "../../../src/runtime-connection/agent-proxy.service.js";
import { LocalStoreService } from "../../../src/storage/local-store.service.js";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
async function fixture(mode: "success" | "failure" | "mismatch" | "cross-turn" | "declining" | "result-usage" | "late-usage") {
  const root = await mkdtemp(join(tmpdir(), "orbit-builder-events-"));
  const store = new LocalStoreService({ filePath: join(root, "state.json") });
  const db = new WorkflowDatabase({ workflowDatabasePath: ":memory:" });
  cleanup.push(async () => { db.onModuleDestroy(); store.onModuleDestroy(); await rm(root, { recursive: true, force: true }); });
  let release!: () => void;
  const operation: AgentBuilderOperation = { tool: "update_agent_plan", status: "succeeded", detail: "已修改候选", fields: ["name"], call: { callId: "sdk-call-1", turnId: mode === "cross-turn" ? "foreign" : "t1", index: 1, startedAt: 10, finishedAt: 12, durationMs: 2, effect: "candidate" } };
  const progress = { generation: { calls: 1, completedCalls: 1, knownUsageCalls: 1, inputTokens: 8, outputTokens: 4 }, summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 4200, contextWindowTokens: 16000 };
  const proxy = new AgentProxyService({ agentBaseUrl: "http://127.0.0.1:9999", fetchImpl: async (url, init) => {
    if (String(url).endsWith("/model-connections")) return Response.json({ connections: [{ reference: "qa", name: "QA" }] });
    const input: AgentBuilderTurnInput = JSON.parse(String(init?.body));
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "profile", profile: builderProfile }) + "\n"));
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "operation", operation }) + "\n"));
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "progress", progress }) + "\n"));
      release = () => {
        if (mode === "declining") controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "progress", progress: { ...progress, generation: { ...progress.generation, inputTokens: 7 } } }) + "\n"));
        const event = mode === "failure" ? { type: "error", code: "BUILDER_CONTEXT_LIMIT", message: "工具循环超出预算" } : { type: "result", result: {
          text: "候选完成", progress: mode === "result-usage" ? { ...progress, reservedTokens: 4300 } : progress, plan: { ...input.plan, name: "候选名称" }, operations: mode === "mismatch" ? [] : [operation], profile: builderProfile, skillVersion: "agent-authoring@1.1.0",
          contextSnapshot: { sessionRevision: 0, memoryRevision: 0, includedMessageIds: [], estimatedInputTokens: 300, inputBudgetTokens: 8000, contextWindowTokens: 16000, outputReserveTokens: 4000, toolReserveTokens: 4000, estimator: "tokenx-1.3-margin-20pct", summaryCalls: 0 },
        } };
        controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
        if (mode === "late-usage") controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "progress", progress }) + "\n"));
        controller.close();
      };
    } }));
  } });
  const skills = { listSkills: async () => [] };
  const service = new AgentBuilderService(store, new AgentProfileService(new AgentProfileRepository(store, db), skills), skills, proxy);
  const session = await service.create({ modelId: "qa" });
  const events: AgentBuilderEvent[] = [];
  const send = () => service.turn(session.id, { revision: 0, modelId: "qa", message: "改名", turnId: "t1" }, event => events.push(event), new AbortController().signal);
  return { service, session, events, operation, send, release: () => release() };
}
it("工具候选先持久化到回合，最终成功时与方案历史一致，回放不重复操作", async () => {
  const qa = await fixture("success"); const pending = qa.send();
  await vi.waitFor(() => expect(qa.events.some(event => event.type === "operation")).toBe(true));
  expect((await qa.service.getTurn(qa.session.id, "t1")).operations).toEqual([qa.operation]);
  expect((await qa.service.get(qa.session.id)).plan.name).toBe("");
  qa.release(); await pending;
  const saved = await qa.service.get(qa.session.id);
  expect(saved.turns?.[0]?.operations).toEqual(saved.messages[1]?.operations);
  expect(saved.plan.name).toBe("候选名称"); expect(saved.revision).toBe(1);
  await qa.send(); expect((await qa.service.get(qa.session.id)).turns).toHaveLength(1);
});
it("后续预算失败保留调用摘要但不提交候选，错误分类不丢失", async () => {
  const qa = await fixture("failure"); const pending = qa.send(); const rejected = expect(pending).rejects.toMatchObject({ code: "BUILDER_CONTEXT_LIMIT" });
  await vi.waitFor(() => expect(qa.events.some(event => event.type === "operation")).toBe(true)); qa.release(); await rejected;
  const saved = await qa.service.get(qa.session.id);
  expect(saved.turns?.[0]).toMatchObject({ status: "failed", operations: [qa.operation], error: { code: "BUILDER_CONTEXT_LIMIT" } });
  expect(saved.plan).toEqual(qa.session.plan); expect(saved.messages).toEqual([]); expect(saved.revision).toBe(0);
});
it.each(["mismatch", "cross-turn"] as const)("%s 操作不能伪装成合法结果保存", async mode => {
  const qa = await fixture(mode); const pending = qa.send(); const rejected = expect(pending).rejects.toThrow();
  if (mode === "mismatch") {
    await vi.waitFor(() => expect(qa.events.some(event => event.type === "operation")).toBe(true)); qa.release();
  }
  await rejected;
  const saved = await qa.service.get(qa.session.id);
  expect(saved.turns?.[0]?.status).toBe("failed"); expect(saved.messages).toEqual([]); expect(saved.plan).toEqual(qa.session.plan);
});

it.each(["declining", "result-usage", "late-usage"] as const)("%s 统计不一致时保留最后合法记录，拒绝提交方案", async mode => {
  const qa = await fixture(mode); const pending = qa.send();
  const rejected = expect(pending).rejects.toMatchObject({ code: "BUILDER_RESULT_INVALID" });
  await vi.waitFor(() => expect(qa.events.some(event => event.type === "progress")).toBe(true));
  qa.release(); await rejected;
  const saved = await qa.service.get(qa.session.id);
  expect(saved.turns?.[0]).toMatchObject({ status: "failed", endReason: "execution_failed", progress: { generation: { inputTokens: 8 }, reservedTokens: 4200 } });
  expect(saved.plan).toEqual(qa.session.plan); expect(saved.messages).toEqual([]);
});
