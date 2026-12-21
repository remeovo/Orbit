import { expect, it, vi } from "vitest";
import { createWorkbenchFixture } from "../../fixtures/workbench.js";
import { builderProfile } from "../../fixtures/builder-profile.js";
import type { AgentBuilderTurnInput } from "@orbit/runtime-contracts";

const progress = { generation: { calls: 2, completedCalls: 2, knownUsageCalls: 0 }, summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 12000, contextWindowTokens: 16000 };
const mainProgress = { ...progress, generation: { calls: 1, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 6000 };
const auth = "Bearer service-token-for-test-0123456789abcdef";
async function setup() {
  const inputs: AgentBuilderTurnInput[] = [];
  const controls = { fail: false, hold: false, aborted: false };
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/model-connections")) return Response.json({ connections: [], configuredModels: ["qa"], defaultModel: "qa" });
    if (String(url).endsWith("/agent-builder/profile")) return Response.json(builderProfile);
    if (!String(url).endsWith("/agent-builder/turn")) throw new Error("unexpected runtime");
    const input: AgentBuilderTurnInput = JSON.parse(String(init?.body)); inputs.push(input);
    if (controls.hold) {
      let closed = false;
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "profile", profile: builderProfile }) + "\n"));
        init?.signal?.addEventListener("abort", () => { controls.aborted = true; if (!closed) { closed = true; controller.close(); } }, { once: true });
      }, cancel() { closed = true; } }));
    }
    if (controls.fail) return new Response([{ type: "profile", profile: builderProfile }, { type: "progress", progress }, { type: "error", code: "BUILDER_MODEL_FAILED", message: "fixture failure" }].map(event => JSON.stringify(event) + "\n").join(""));
    const plan = input.message.includes("前缀") ? { ...input.plan, preferences: "必须以译文：开头" } : { ...input.plan, name: "译者", systemPrompt: "只翻译英文，保留 Orbit 与数字", preferences: "简洁" };
    const operations = [{ tool: "update_agent_plan", status: "succeeded", detail: "修改方案", fields: input.message.includes("前缀") ? ["preferences"] : ["name", "systemPrompt"] }];
    const contextSnapshot = { sessionRevision: input.sessionRevision, memoryRevision: 0, includedMessageIds: input.history.map(message => message.id), estimatedInputTokens: 100, inputBudgetTokens: 9856, contextWindowTokens: 16000, outputReserveTokens: 2048, toolReserveTokens: 4096, estimator: "tokenx-1.3-margin-20pct", summaryCalls: 0 };
    return new Response([{ type: "profile", profile: builderProfile }, { type: "progress", progress }, { type: "result", result: { text: "方案已更新，请确认", plan, operations, progress, profile: builderProfile, skillVersion: `agent-authoring@${builderProfile.skill.version}`, contextSnapshot } }].map(event => JSON.stringify(event) + "\n").join(""));
  };
  return { ...await createWorkbenchFixture(fetchImpl), inputs, controls };
}
function begin(qa: Awaited<ReturnType<typeof setup>>, id: string, turnId: string, message = "设计") {
  qa.state.begin(id, { turnId, revision: qa.state.get(id).revision, message });
  const { token, grant } = qa.grants.open(id, turnId); grant.mainProgress = mainProgress;
  return { token, grant };
}
it("多轮续接同一配置会话，主会话只传目标而不复制全历史，保留身份版本、偏好与预算", async () => {
  const qa = await setup();
  try {
    const session = qa.state.create({ modelId: "qa" }), first = begin(qa, session.id, "one");
    const created = await qa.operations.call(first.token, auth, { operationId: "design1", tool: "design_agent", arguments: { message: "设计翻译助手" } });
    expect(created.status).toBe("succeeded"); const task = qa.state.get(session.id).tasks[0]!;
    expect(task).toMatchObject({ status: "awaiting_user", designSessionId: expect.any(String), progress });
    expect(await qa.agents.listAgents()).toHaveLength(0);
    const original = await qa.builder.get(task.designSessionId!); expect(original.profile).toEqual(builderProfile);
    expect(qa.inputs[0]!.executionBudget).toEqual({ maxModelCalls: 14, maxReservedTokens: 106000, maxToolCalls: 11 });
    expect(qa.inputs[0]!.history).toEqual([]);
    expect(qa.inputs[0]!.message).toBe("设计"); expect(qa.inputs[0]!.delegatedGoal).toBe("设计翻译助手");
    qa.state.complete(session.id, "one", { reply: "请继续" }); qa.grants.close(first.token);
    const second = begin(qa, session.id, "two", "只修改前缀");
    const updated = await qa.operations.call(second.token, auth, { operationId: "design2", tool: "design_agent", arguments: { taskId: task.id, message: "只修改前缀" } });
    expect(updated.status).toBe("succeeded"); expect(qa.state.get(session.id).tasks).toHaveLength(1);
    const design = await qa.builder.get(task.designSessionId!); expect(design.plan.systemPrompt).toBe(original.plan.systemPrompt); expect(design.plan.preferences).toContain("译文："); expect(design.messages).toHaveLength(4);
    expect(qa.inputs[1]!.sessionId).toBe(qa.inputs[0]!.sessionId); expect(qa.inputs[1]!.history).toHaveLength(2);
    const saved = await qa.operations.call(second.token, auth, { operationId: "save", tool: "save_agent_design", arguments: { taskId: task.id, revision: design.revision } });
    expect(saved.status).toBe("succeeded"); expect((await qa.agents.listAgents())[0]?.systemPrompt).toContain("译文：");
    expect(qa.state.get(session.id).tasks[0]?.status).toBe("succeeded");
    expect(await qa.operations.call(second.token, auth, { operationId: "save", tool: "save_agent_design", arguments: { taskId: task.id, revision: design.revision } })).toEqual(saved);
    expect(await qa.agents.listAgents()).toHaveLength(1);
  } finally { await qa.close(); }
});
it("会话越界、方案过期、人工卡片修改与预算不足均明确失败，原方案保留", async () => {
  const qa = await setup();
  try {
    const session = qa.state.create({ modelId: "qa" }), first = begin(qa, session.id, "one");
    await qa.operations.call(first.token, auth, { operationId: "design", tool: "design_agent", arguments: { message: "翻译" } });
    const task = qa.state.get(session.id).tasks[0]!, before = await qa.builder.get(task.designSessionId!);
    const stale = await qa.operations.call(first.token, auth, { operationId: "stale", tool: "save_agent_design", arguments: { taskId: task.id, revision: before.revision - 1 } });
    expect(stale).toMatchObject({ status: "failed", error: { code: "WORKBENCH_CONFLICT" } });
    const other = qa.state.create({ modelId: "qa" }); await expect(qa.taskTools.design(other.id, task.id)).rejects.toMatchObject({ status: 404 });
    first.grant.childUsage.reservedTokens = 128000;
    const blocked = await qa.operations.call(first.token, auth, { operationId: "budget", tool: "design_agent", arguments: { taskId: task.id, message: "前缀" } });
    expect(blocked.status).toBe("failed"); expect(qa.inputs).toHaveLength(1); expect((await qa.builder.get(before.id)).plan).toEqual(before.plan);
    first.grant.childUsage.reservedTokens = 12000;
    const save = await qa.operations.call(first.token, auth, { operationId: "save", tool: "save_agent_design", arguments: { taskId: task.id, revision: before.revision } }); expect(save.status).toBe("succeeded");
    const card = (await qa.agents.listAgents())[0]!;
    await qa.agents.updateAgent(card.id, { revision: card.revision, name: "人工编辑" });
    const conflict = await qa.operations.call(first.token, auth, { operationId: "after-manual", tool: "design_agent", arguments: { taskId: task.id, message: "前缀" } });
    expect(conflict).toMatchObject({ status: "failed", error: { code: "WORKBENCH_CONFLICT" } }); expect(qa.inputs).toHaveLength(1);
    expect((await qa.agents.getAgent(card.id))?.name).toBe("人工编辑");
  } finally { await qa.close(); }
});
it("停止后的任务可继续，明确放弃的任务不自动恢复；读取方案不能触发模型", async () => {
  const qa = await setup();
  try {
    const session = qa.state.create({ modelId: "qa" }), first = begin(qa, session.id, "one");
    await qa.operations.call(first.token, auth, { operationId: "design", tool: "design_agent", arguments: { message: "翻译" } });
    const task = qa.state.get(session.id).tasks[0]!;
    qa.state.cancel(session.id, "one"); qa.grants.close(first.token);
    const next = begin(qa, session.id, "two", "只修改前缀");
    expect((await qa.operations.call(next.token, auth, { operationId: "read", tool: "get_agent_design", arguments: { taskId: task.id } })).status).toBe("succeeded"); expect(qa.inputs).toHaveLength(1);
    expect((await qa.operations.call(next.token, auth, { operationId: "continue", tool: "design_agent", arguments: { taskId: task.id, message: "前缀" } })).status).toBe("succeeded");
    await qa.operations.call(next.token, auth, { operationId: "abandon", tool: "abandon_agent_design", arguments: { taskId: task.id } });
    expect(qa.state.get(session.id).currentTaskId).toBeUndefined();
    const rejected = await qa.operations.call(next.token, auth, { operationId: "again", tool: "design_agent", arguments: { taskId: task.id, message: "前缀" } });
    expect(rejected.status).toBe("failed"); expect(qa.inputs).toHaveLength(2); expect(await qa.agents.listAgents()).toHaveLength(0);
  } finally { await qa.close(); }
});

it("停止传播到正在运行的配置子 Agent，半轮不会覆盖原方案或创建新会话", async () => {
  const qa = await setup();
  try {
    const session = qa.state.create({ modelId: "qa" }), first = begin(qa, session.id, "one");
    await qa.operations.call(first.token, auth, { operationId: "design", tool: "design_agent", arguments: { message: "翻译" } });
    const task = qa.state.get(session.id).tasks[0]!, original = await qa.builder.get(task.designSessionId!);
    qa.state.complete(session.id, "one", { reply: "继续" }); qa.grants.close(first.token);
    const next = begin(qa, session.id, "two", "修改前缀"); qa.controls.hold = true;
    const pending = qa.operations.call(next.token, auth, { operationId: "held", tool: "design_agent", arguments: { taskId: task.id, message: "修改前缀" } });
    await vi.waitFor(() => expect(qa.inputs).toHaveLength(2));
    qa.state.cancel(session.id, "two"); qa.grants.abort(session.id, "two");
    await pending;
    expect(qa.controls.aborted).toBe(true);
    const after = await qa.builder.get(original.id);
    expect(after.plan).toEqual(original.plan); expect(after.messages).toEqual(original.messages); expect(after.turns?.at(-1)?.status).toBe("cancelled");
    expect(qa.state.get(session.id).tasks).toHaveLength(1); expect(qa.state.get(session.id).tasks[0]?.status).toBe("cancelled");
  } finally { await qa.close(); }
});

it("主摘要调用与专业委派共同扣除次数预算，达到上限不能启动子模型", async () => {
  const qa = await setup();
  try {
    const session = qa.state.create({ modelId: "qa" }), parent = begin(qa, session.id, "one");
    parent.grant.mainProgress = { ...mainProgress, summary: { calls: 3, completedCalls: 3, knownUsageCalls: 0 } };
    const first = await qa.operations.call(parent.token, auth, { operationId: "design", tool: "design_agent", arguments: { message: "翻译" } });
    expect(first.status).toBe("succeeded"); expect(qa.inputs[0]!.executionBudget?.maxModelCalls).toBe(11);
    parent.grant.mainProgress = { ...mainProgress, generation: { calls: 8, completedCalls: 8, knownUsageCalls: 0 }, summary: { calls: 6, completedCalls: 6, knownUsageCalls: 0 } };
    const second = await qa.operations.call(parent.token, auth, { operationId: "blocked", tool: "design_agent", arguments: { taskId: qa.state.get(session.id).tasks[0]!.id, message: "继续" } });
    expect(second.status).toBe("failed"); expect(qa.inputs).toHaveLength(1);
  } finally { await qa.close(); }
});

it("失败专业设计的已消耗用量也回传主模型，不能通过失败委派丢失预算", async () => {
  const qa = await setup();
  try {
    const session = qa.state.create({ modelId: "qa" }), parent = begin(qa, session.id, "one");
    qa.controls.fail = true;
    const failed = await qa.operations.call(parent.token, auth, { operationId: "failed", tool: "design_agent", arguments: { message: "翻译" } });
    expect(failed.status).toBe("failed");
    expect(failed.result?.executionUsage).toEqual({ calls: 2, reservedTokens: 12000, toolCalls: 0 });
    expect(parent.grant.childUsage).toEqual(failed.result?.executionUsage);
    expect(qa.state.get(session.id).tasks[0]?.status).toBe("failed");
  } finally { await qa.close(); }
});
