import { createServer } from "node:net";
import { expect, it, vi } from "vitest";
import type { AgentBuilderSession, WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";

/** 云端多任务与长对话联合验证，全部产品数据及进程隔离，不改已有模型配置。 */
it.skipIf(!process.env.ORBIT_WORKBENCH_CONTEXT_LIVE)("长主会话：翻译 → 报告 → 历史归纳 → 返回翻译，保存并独立试跑", async () => {
  const root = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT;
  if (!root) throw new Error("缺少已有模型连接目录。");
  const socket = createServer(); await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address(); if (!address || typeof address === "string") throw new Error("port");
  const port = address.port; await new Promise<void>(resolve => socket.close(() => resolve()));
  const qa = await createBuilderLiveHttp(root, port, { ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${port}` });
  try {
    const modelId = process.env.ORBIT_WORKBENCH_LIVE_MODEL;
    if (!modelId) throw new Error("需显式指定规划模型。");
    const extended = Boolean(process.env.ORBIT_WORKBENCH_CONTEXT_LONG_LIVE);
    const startedAt = Date.now();
    let view = await qa.api<WorkbenchSessionView>("/api/workbench/sessions", { modelId });
    async function turn(message: string) {
      const path = `/api/workbench/sessions/${view.id}`, payload = { turnId: crypto.randomUUID(), revision: view.revision, message };
      await qa.api(path + "/messages", payload);
      await vi.waitFor(async () => { view = await qa.api<WorkbenchSessionView>(path); expect(view.turns.at(-1)?.status).not.toBe("running"); }, { timeout: 70000, interval: 300 });
      if (view.turns.at(-1)?.status !== "succeeded") console.log("CONTEXT_LIVE_FAILURE", JSON.stringify({ turn: view.turns.at(-1), operations: view.operations.map(({ tool, status, error }) => ({ tool, status, error })) }));
      expect(view.turns.at(-1)?.status).toBe("succeeded");
      expect((await qa.api<{ replayed: boolean }>(path + "/messages", payload)).replayed).toBe(true);
      if (extended) {
        const saved = view.turns.at(-1)!;
        console.log("CONTEXT_LONG_TURN", JSON.stringify({ ordinal: saved.ordinal, turnId: saved.id,
          durationMs: (saved.finishedAt ?? saved.startedAt) - saved.startedAt, summaryCalls: saved.progress?.summary.calls,
          generationCalls: saved.progress?.generation.calls, memoryRevision: view.memory?.revision }));
      }
    }
    await turn("请委派配置子 Agent，设计名为‘QA跨任务译者’的助手，只把英文翻成简洁中文，保留 Orbit 和全部数字，不解释不补充。用当前模型、不绑定技能，先只做方案不创建卡片。");
    expect(view.tasks).toHaveLength(1);
    const translator = view.tasks[0]!, first = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${translator.designSessionId}`);
    await turn("现在创建另一个独立配置任务，设计名为‘QA跨任务报告’的助手：只根据提供的数据写报告，不能补造数字，偏好为每次输出以‘报告：’开头。用当前模型、不绑定技能。只做方案，不创建卡片，之前翻译方案保留。");
    expect(view.tasks).toHaveLength(2);
    const reporter = view.tasks.find(task => task.id !== translator.id)!, report = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${reporter.designSessionId}`);
    expect(view.currentTaskId).toBe(reporter.id);
    for (let i = 0; i < 7; i++) await turn(`仅讨论工作台的背景资料${i + 1}，不要调用工具或修改任何 Agent 配置，不把这些背景当成任一 Agent 的要求。${"背景记录：团队希望保留清晰的设计过程、可核对的历史原文、独立的任务和产物引用。旧方案是讨论背景，最新方案以服务端为准。".repeat(4)}本次只回复‘背景已记录’，无需展开。`);
    if (extended) {
      for (const topic of ["客服交接", "版本回溯", "任务归属", "审批说明", "附件数据", "独立试跑", "并行处理", "失败排查"]) {
        await turn(`聊一下${topic}。假设一个团队有两个交接人、各自维护独立任务，每次交接都要让接手者能核对原话、已完成事项、待确认事项和真实结果。用一句中文建议解释${topic}最好怎么记录。只是讨论，请勿调用产品工具或改动已有任务。`);
      }
      expect(view.tasks).toHaveLength(2);
      expect(view.currentTaskId).toBe(reporter.id);
    }
    const translationTarget = extended ? "「QA跨任务译者」" : translator.id;
    await turn(`回到原来的翻译任务 ${translationTarget}，只修改偏好：输出必须以‘译文：’开头。保留名称、职责、模型和技能，不能带入报告助手的偏好。委派原子任务继续，先不创建卡片。`);
    expect(view.tasks).toHaveLength(2); expect(view.currentTaskId).toBe(translator.id);
    expect(view.memory).toBeDefined(); expect(view.memory!.revision).toBeGreaterThan(0);
    expect(view.turns.some(t => (t.progress?.summary.calls ?? 0) > 0)).toBe(true);
    const changed = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${translator.designSessionId}`);
    const unchanged = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${reporter.designSessionId}`);
    expect(unchanged.plan).toEqual(report.plan); expect(changed.plan.systemPrompt).toBe(first.plan.systemPrompt);
    expect(changed.plan.preferences).toContain("译文："); expect(changed.plan.preferences).not.toContain("报告：");
    expect(view.turns.at(-1)?.contextSnapshot?.estimatedInputTokens).toBeLessThanOrEqual(view.turns.at(-1)!.contextSnapshot!.inputBudgetTokens);
    await turn(`确认翻译方案，请将任务 ${translator.id} 保存成真实卡片，保留全部配置，不发布、不试跑。`);
    const agentId = view.resources.find(resource => resource.type === "agent")?.id; expect(agentId).toBeDefined();
    await turn(`独立试跑刚保存的 ${agentId}，输入 ${JSON.stringify({ text: "Orbit shipped 120 items." })}，只启动一次。`);
    const runId = view.resources.find(resource => resource.type === "run")?.id; expect(runId).toBeDefined();
    let run!: WorkflowRunSnapshot;
    await vi.waitFor(async () => { run = await qa.api<WorkflowRunSnapshot>(`/api/workflow-runs/${runId}`); expect(run.status).toBe("succeeded"); }, { timeout: 60000, interval: 300 });
    const output = JSON.stringify(run.output); for (const word of ["译文：", "Orbit", "120"]) expect(output).toContain(word);
    expect(output).not.toContain("报告：");
    const reloaded = await qa.api<WorkbenchSessionView>(`/api/workbench/sessions/${view.id}`);
    expect(reloaded.memory).toEqual(view.memory); expect(reloaded.currentTaskId).toBe(translator.id);
    expect((await qa.api<{ agents: unknown[] }>("/api/agents")).agents).toHaveLength(1);
    expect(reloaded.history.totalTurns).toBe(extended ? 20 : 12);
    console.log("WORKBENCH_CONTEXT_LIVE_RESULT", JSON.stringify({ modelId, sessionId: view.id, runId, turns: reloaded.history.totalTurns,
      durationMs: Date.now() - startedAt, tasks: view.tasks.map(({ id, designSessionId }) => ({ id, designSessionId })), memoryRevision: view.memory?.revision,
      coveredThroughMessageId: view.memory?.coveredThroughMessageId, context: view.turns.at(-1)?.contextSnapshot, output: run.output }));
  } finally { await qa.close(); }
}, 600000);
