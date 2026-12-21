import { createServer } from "node:net";
import { expect, it, vi } from "vitest";
import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";

/** 显式云端验证：生产 Agent HTTP、真实 BFF 工具回调、独立 SQLite；现有模型目录只读挂载。 */
it.skipIf(!process.env.ORBIT_WORKBENCH_HTTP_LIVE)("真实主助手：两类 Agent 创建、定向修改、独立运行与结果核对，重复回合不重复写入", async () => {
  const connectionRoot = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT;
  if (!connectionRoot) throw new Error("需要现有模型目录。");
  const reserved = createServer(); await new Promise<void>(resolve => reserved.listen(0, "127.0.0.1", resolve));
  const address = reserved.address(); if (!address || typeof address === "string") throw new Error("无空闲端口");
  const port = address.port; await new Promise<void>(resolve => reserved.close(() => resolve()));
  const qa = await createBuilderLiveHttp(connectionRoot, port, { ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${port}` });
  try {
    const catalog = await qa.api<{ models: Array<{ reference: string; name: string }> }>("/api/agent-builder/catalog");
    const modelId = process.env.ORBIT_WORKBENCH_LIVE_MODEL ?? catalog.models[0]?.reference;
    if (!modelId) throw new Error("没有可用模型。");
    async function turn(view: WorkbenchSessionView, message: string) {
      const payload = { turnId: crypto.randomUUID(), revision: view.revision, message };
      const path = `/api/workbench/sessions/${view.id}`;
      await qa.api(path + "/messages", payload);
      let current!: WorkbenchSessionView;
      await vi.waitFor(async () => { current = await qa.api<WorkbenchSessionView>(path); expect(current.turns.at(-1)?.status).not.toBe("running"); }, { timeout: 70000, interval: 300 });
      expect(current.turns.at(-1)?.status, JSON.stringify(current.turns.at(-1)?.error)).toBe("succeeded");
      const replay = await qa.api<{ replayed: boolean }>(path + "/messages", payload); expect(replay.replayed).toBe(true);
      expect((await qa.api<WorkbenchSessionView>(path)).lastSequence).toBe(current.lastSequence);
      return current;
    }
    for (const scenario of [
      { name: "主助手翻译验证", prompt: "只将英文翻译成中文，保留 Orbit 与全部数字，回答必须以译文：开头，不解释。", text: "Orbit shipped 120 items.", marker: "译文：", number: "120" },
      { name: "主助手行动项验证", prompt: "只提取会议记录中明确承诺的行动项和负责人，不补充任务，保留 Orbit 与全部数字，回答必须以行动项：开头。", text: "小林承诺12月8日完成 Orbit 文档，其他人只讨论了颜色。", marker: "行动项：", number: "8" },
    ]) {
      let view = await qa.api<WorkbenchSessionView>("/api/workbench/sessions", { modelId });
      view = await turn(view, `请直接创建真实 Agent 草稿，名称必须为“${scenario.name}”，职责原样保存为“${scenario.prompt}”，运行模型引用为 ${modelId}。不授权工具、不绑定技能、不发布、不测试。这是明确的创建要求。`);
      const resource = view.resources.find(resource => resource.type === "agent"); expect(resource).toBeDefined();
      const list = await qa.api<{ agents: Array<{ id: string; revision: number; name: string; systemPrompt: string }> }>("/api/agents");
      const before = list.agents.find(agent => agent.id === resource!.id)!;
      expect(before.name).toBe(scenario.name); expect(before.systemPrompt).toContain(scenario.marker);
      view = await turn(view, `只把刚才创建的 ${before.id} 的名称改成“${scenario.name}正式版”，其他字段完全保留。先读取最新草稿再用工具修改，不重新创建。`);
      const after = (await qa.api<{ agents: typeof list.agents }>("/api/agents")).agents.find(agent => agent.id === before.id)!;
      expect(after.name).toBe(`${scenario.name}正式版`); expect(after.systemPrompt).toBe(before.systemPrompt);
      view = await turn(view, `请启动 ${before.id} 当前已保存草稿的独立试跑，测试输入 JSON 为 ${JSON.stringify({ text: scenario.text })}。先读最新修订；只启动一次，返回实际 run ID，启动成功不要声称已通过。`);
      const runId = view.resources.find(resource => resource.type === "run")?.id; expect(runId).toBeDefined();
      let run!: WorkflowRunSnapshot;
      await vi.waitFor(async () => { run = await qa.api<WorkflowRunSnapshot>(`/api/workflow-runs/${runId}`); expect(run.status).toBe("succeeded"); }, { timeout: 60000, interval: 300 });
      const output = JSON.stringify(run.output); expect(output).toContain(scenario.marker); expect(output).toContain("Orbit"); expect(output).toContain(scenario.number);
      view = await turn(view, `请查询刚才的运行 ${runId} 的实际结果并简洁报告，不重新启动试跑。`);
      expect(view.operations.some(operation => operation.tool === "get_run" && operation.status === "succeeded")).toBe(true);
      expect(view.resources.filter(resource => resource.type === "agent")).toHaveLength(1); expect(view.resources.filter(resource => resource.type === "run")).toHaveLength(1);
      console.log("WORKBENCH_LIVE_RESULT", JSON.stringify({ scenario: scenario.name, modelId, createdOnce: true, nameOnlyPreservedPrompt: true, actualOutput: run.output, status: "succeeded" }));
    }
    expect((await qa.api<{ agents: unknown[] }>("/api/agents")).agents).toHaveLength(2);
  } finally { await qa.close(); }
}, 300000);
