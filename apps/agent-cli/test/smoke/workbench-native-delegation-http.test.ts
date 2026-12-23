import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentBuilderSession, WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { WorkflowDraft, WorkflowRunSnapshot } from "@orbit/workflow-core";
import { expect, it, vi } from "vitest";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";
import { startModelProvider } from "../fixtures/model-provider.js";
import { builderWorkflowFixture } from "../fixtures/builder-workflow-design.js";

it.skipIf(!process.env.ORBIT_WORKBENCH_TOOL_HTTP)("Mastra 原生委派通过产品 HTTP 续接 Agent 和 Workflow 设计，保存、试跑、发版和取消沿用同一任务边界", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-native-delegation-"));
  let qa: Awaited<ReturnType<typeof createBuilderLiveHttp>> | undefined;
  let mainTool: { name: string; input: Record<string, unknown> };
  let patch: Record<string, unknown>;
  let workflowDesign = builderWorkflowFixture("qa-native");
  const publishedVersions: string[] = [];
  let cancelDesign = false;
  let startedChild = false;
  let output = "";
  const provider = await startModelProvider({
    selectTool: body => {
      const names = body.tools?.map((tool: { function: { name: string } }) => tool.function.name) ?? [];
      if (names.includes("agent-builder")) return mainTool;
      if (names.includes("update_workflow_design")) return { name: "update_workflow_design", input: { design: workflowDesign } };
      if (names.includes("update_agent_plan")) return { name: "update_agent_plan", input: patch };
    },
    text: body => {
      const prompt = JSON.stringify(body.messages);
      if (prompt.includes("Orbit 工作台主助手")) return "请检查当前结果。";
      if (cancelDesign && body.tools?.length) { startedChild = true; provider.state.hold = true; }
      if (prompt.includes("update_workflow_design")) return "流程方案已更新，请确认。";
      if (prompt.includes("update_agent_plan")) return "配置已更新，请确认。";
      return JSON.stringify({ text: output });
    },
  });
  try {
    const config = join(root, "models.json");
    await writeFile(config, JSON.stringify({ providers: { qa: { provider: "openai-compatible", baseUrl: provider.baseUrl } }, models: { "qa-native": { provider: "qa", modelId: "test", supportsTools: true } } }));
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (!address || typeof address === "string") throw new Error("无空闲测试端口。");
    qa = await createBuilderLiveHttp(root, address.port, { ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${address.port}`, MODEL_CONFIG_FILE: config, MODEL_CODING: "" });
    const { api } = qa;
    const view = (id: string) => api<WorkbenchSessionView>(`/api/workbench/sessions/${id}`);
    async function turn(current: WorkbenchSessionView, message: string, status: "succeeded" | "failed" = "succeeded") {
      const path = `/api/workbench/sessions/${current.id}/messages`;
      const payload = { turnId: randomUUID(), revision: current.revision, message };
      await api(path, payload);
      const finished = await vi.waitFor(async () => {
        const next = await view(current.id);
        expect(next.turns.at(-1)?.status).not.toBe("running");
        return next;
      }, { timeout: 10000, interval: 50 });
      expect(finished.turns.at(-1)?.status, JSON.stringify({ error: finished.turns.at(-1)?.error, operationError: finished.operations.at(-1)?.error })).toBe(status);
      expect(await api(path, payload)).toMatchObject({ replayed: true });
      return finished;
    }
    for (const scenario of [
      { name: "术语翻译", prompt: "将英文翻译成中文，保留 Orbit 术语。", input: "Orbit shipped 120 items.", output: "译文：Orbit 已出货 120 件。", prefix: "译文：" },
      { name: "提取行动项", prompt: "从会议记录提取明确承诺的负责人和日期。", input: "小林承诺 8 日交付。", output: "行动项：小林 8 日交付。", prefix: "行动项：" },
    ]) {
      let current = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "qa-native" });
      const firstRequest = provider.requests.length;
      patch = { name: scenario.name, systemPrompt: scenario.prompt, modelId: "qa-native" };
      mainTool = { name: "agent-builder", input: { prompt: JSON.stringify({ goal: scenario.prompt }) } };
      current = await turn(current, scenario.prompt);
      expect(current.tasks).toHaveLength(1);
      expect(current.resources).toEqual([]);
      const task = current.tasks[0]!;
      expect(task).toMatchObject({ status: "awaiting_user", progress: { generation: { calls: 2, completedCalls: 2 } } });
      const operation = current.operations.at(-1);
      expect(operation).toMatchObject({ tool: "design_agent", status: "succeeded", result: { executionUsage: { calls: 2, toolCalls: 1 } } });
      const requests = provider.requests.slice(firstRequest);
      expect(requests).toHaveLength(4);
      const primaryNames = requests[0]!.body.tools.map((tool: { function: { name: string } }) => tool.function.name);
      expect(primaryNames).toContain("agent-builder");
      expect(primaryNames).not.toContain("design_agent");
      expect(JSON.stringify(requests[1]!.body)).not.toContain("Orbit 工作台主助手");
      expect(JSON.stringify(requests[3]!.body.messages)).toContain(task.id);

      const path = `/api/agent-builder/sessions/${task.designSessionId}`;
      const initial = await api<AgentBuilderSession>(path);
      patch = { preferences: `输出以${scenario.prefix}开头` };
      mainTool = { name: "agent-builder", input: { prompt: JSON.stringify({ goal: String(patch.preferences), taskId: task.id }) } };
      current = await turn(await view(current.id), String(patch.preferences));
      const updated = await api<AgentBuilderSession>(path);
      expect(current.tasks).toHaveLength(1);
      expect(updated.plan).toEqual({ ...initial.plan, ...patch });
      expect(updated.revision).toBeGreaterThan(initial.revision);

      mainTool = { name: "save_agent_design", input: { taskId: task.id, revision: updated.revision } };
      current = await turn(current, "保存当前配置方案");
      const agent = current.resources.find(resource => resource.type === "agent")!;
      expect(agent).toBeDefined();
      output = scenario.output;
      mainTool = { name: "test_agent", input: { agentId: agent.id, revision: agent.revision, inputs: { text: scenario.input } } };
      current = await turn(current, "试跑已保存配置");
      const run = current.resources.find(resource => resource.type === "run")!;
      const result = await vi.waitFor(async () => {
        const snapshot = await api<WorkflowRunSnapshot>(`/api/workflow-runs/${run.id}`);
        expect(snapshot.status).toBe("succeeded");
        return snapshot;
      }, { timeout: 10000, interval: 50 });
      expect(JSON.stringify(result.output)).toContain(output);

      const releaseNotes = `${scenario.name}首版`;
      mainTool = { name: "publish_agent_version", input: { agentId: agent.id, revision: agent.revision, releaseNotes } };
      current = await turn(current, `给${scenario.name}发布固定版本，说明：${releaseNotes}`);
      const published = current.resources.find(resource => resource.type === "agent" && resource.id === agent.id);
      expect(published?.versionId).toEqual(expect.any(String));
      publishedVersions.push(published!.versionId!);
      expect(current.operations.at(-1)).toMatchObject({ tool: "publish_agent_version", status: "succeeded", result: { version: { id: published?.versionId, version: 1, releaseNotes } } });
      const versions = await api<{ versions: unknown[] }>(`/api/agent-versions?agentProfileId=${agent.id}`);
      expect(versions.versions).toMatchObject([{ id: published?.versionId, instructions: [expect.stringContaining(scenario.prompt)], version: 1 }]);
    }
    expect((await api<{ agents: unknown[] }>("/api/agents")).agents).toHaveLength(2);

    workflowDesign = {
      ...workflowDesign,
      roles: workflowDesign.roles.map(({ id, purpose }, index) => ({ id, purpose, agentVersionId: publishedVersions[index]! })),
    };
    let flow = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "qa-native" });
    const goal = "复用两个固定版本设计串行翻译与审校流程，先只保存方案";
    const initialRequest = provider.requests.length;
    mainTool = { name: "agent-workflow-designer", input: { prompt: JSON.stringify({ goal }) } };
    flow = await turn(flow, goal);
    const [task] = flow.tasks;
    expect(flow.tasks).toHaveLength(1);
    expect(task).toMatchObject({ kind: "workflow-design", status: "awaiting_user" });
    expect(flow.resources).toEqual([]);
    expect(provider.requests[initialRequest]?.body.tools.map((tool: { function: { name: string } }) => tool.function.name)).toContain("agent-workflow-designer");
    expect(JSON.stringify(provider.requests[initialRequest + 1]?.body)).not.toContain("Orbit 工作台主助手");
    const designPath = `/api/agent-builder/sessions/${task!.designSessionId}`;
    const before = await api<AgentBuilderSession>(designPath);
    const name = "同一任务继续修改后的名称";
    workflowDesign = { ...workflowDesign, draft: { ...workflowDesign.draft, name } };
    mainTool = { name: "agent-workflow-designer", input: { prompt: JSON.stringify({ goal: `只改名称为${name}`, taskId: task!.id }) } };
    flow = await turn(await view(flow.id), `只改名称为${name}`);
    const after = await api<AgentBuilderSession>(designPath);
    expect(flow.tasks.map(task => task.id)).toEqual([task!.id]);
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(after.workflowDesign).toMatchObject({ roles: before.workflowDesign?.roles, draft: { name, nodes: before.workflowDesign?.draft.nodes } });
    mainTool = { name: "save_workflow_design", input: { taskId: task!.id, revision: after.revision } };
    flow = await turn(flow, "保存为可编辑画布");
    const draftPath = `/api/workflows/${flow.resources.find(resource => resource.type === "workflow")?.id}`;
    const draft = await api<WorkflowDraft>(draftPath);
    const edited = await api<WorkflowDraft>(draftPath, { expectedRevision: draft.revision, draft: { ...draft, name: "画布手动修改" } }, "PUT");
    mainTool = { name: "agent-workflow-designer", input: { prompt: JSON.stringify({ goal: "继续修改原方案", taskId: task!.id }) } };
    flow = await turn(await view(flow.id), "继续修改原方案", "failed");
    expect(flow.operations.at(-1)).toMatchObject({ tool: "design_workflow", status: "failed", error: { code: "WORKBENCH_CONFLICT" } });
    expect(await api<WorkflowDraft>(draftPath)).toEqual(edited);

    const cancelSession = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "qa-native" });
    const turnId = randomUUID();
    mainTool = { name: "agent-builder", input: { prompt: JSON.stringify({ goal: "配置待取消助手" }) } };
    cancelDesign = true;
    await api(`/api/workbench/sessions/${cancelSession.id}/messages`, { turnId, revision: cancelSession.revision, message: "配置待取消助手" });
    await vi.waitFor(() => expect(startedChild).toBe(true));
    await api(`/api/workbench/sessions/${cancelSession.id}/turns/${turnId}/cancel`, {});
    provider.state.hold = false;
    const cancelled = await view(cancelSession.id);
    expect(cancelled.turns.at(-1)?.status).toBe("cancelled");
    expect(cancelled.tasks).toMatchObject([{ status: "cancelled" }]);
    await vi.waitFor(() => expect(provider.state.abortedHolds).toBe(1), { timeout: 5000 });
    const design = await api<AgentBuilderSession>(`/api/agent-builder/sessions/${cancelled.tasks[0]!.designSessionId}`);
    expect(design.messages).toEqual([]);
    expect(cancelled.resources).toEqual([]);
  } finally {
    await qa?.close();
    await provider.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60000);
