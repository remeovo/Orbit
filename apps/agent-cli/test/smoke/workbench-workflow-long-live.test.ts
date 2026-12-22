import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import { builtinNodeRegistry, type AgentVersion, type WorkflowDraft, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";

const stages = ["受理", "归档", "分类", "核对", "复核", "交付"] as const;

/** 从真实主对话设计并运行六角色交接，逐节点核对实际数据，而非仅检查最终状态。 */
it.skipIf(!process.env.ORBIT_WORKBENCH_WORKFLOW_LONG_LIVE)("云端主助手：六级交接保持顺序、固定版本和每一级的真实输出", async () => {
  const root = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT;
  const modelId = process.env.ORBIT_WORKBENCH_LIVE_MODEL;
  if (!root || !modelId) throw new Error("需要显式模型和只读连接目录。");
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address();
  if (!address || typeof address === "string") throw new Error("隔离主助手没有可用端口。");
  const port = address.port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const qa = await createBuilderLiveHttp(root, port, { ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${port}` });
  try {
    const versions: AgentVersion[] = [];
    for (const stage of stages) {
      const systemPrompt = `你负责工单的${stage}环节。输入字段 text 是一条交接记录。逐字保留输入 text 的全部字符，在末尾拼接“>${stage}”，仅返回拼接后的单行文本，不加引号、空格、解释或其它格式。`;
      const { agent } = await qa.api<{ agent: { id: string } }>("/api/agents", {
        name: `QA长链${stage}`, description: systemPrompt, systemPrompt, configuration: { modelId },
      });
      versions.push((await qa.api<{ version: AgentVersion }>(`/api/agents/${agent.id}/versions`, {})).version);
    }
    const startedAt = Date.now();
    let view = await qa.api<WorkbenchSessionView>("/api/workbench/sessions", { modelId });
    const path = `/api/workbench/sessions/${view.id}`;
    async function turn(message: string) {
      const start = Date.now();
      const payload = { turnId: crypto.randomUUID(), revision: view.revision, message };
      await qa.api(path + "/messages", payload);
      await vi.waitFor(async () => {
        view = await qa.api<WorkbenchSessionView>(path);
        expect(view.turns.at(-1)).toMatchObject({ id: payload.turnId, status: expect.not.stringMatching(/^running$/) });
      }, { timeout: 70000, interval: 300 });
      const current = view.turns.at(-1)!;
      const operations = view.operations.filter(op => op.turnId === current.id);
      console.log("WORKBENCH_LONG_TURN", JSON.stringify({ turnId: current.id, status: current.status, durationMs: Date.now() - start,
        calls: operations.map(({ tool, status, error }) => ({ tool, status, error })) }));
      expect(current.status, JSON.stringify({ message, error: current.error, reply: current.reply })).toBe("succeeded");
      expect((await qa.api<{ replayed: boolean }>(path + "/messages", payload)).replayed).toBe(true);
      return operations;
    }

    const routing = stages.map((stage, index) => `${stage} ${versions[index]!.id}`).join("、");
    expect(await turn(`我们要做一条工单交接流程，每次会提供一条必填字符串 text。请让 Workflow 设计助手使用这六个已发布的固定版本，按这里的顺序逐个执行：${routing}。每位都只接收 text，第一位读原始 text，后续每位输入就是上一位返回的 result.text，全程不回读原文、不并行。对外只交付一个字符串字段 text，值直接取第六位的 result.text。需求已明确，先给我方案，等我确认再生成草稿。`))
      .toEqual(expect.arrayContaining([expect.objectContaining({ tool: "design_workflow", status: "succeeded" })]));
    expect(view.tasks).toHaveLength(1);
    expect(view.resources.filter(resource => resource.type === "workflow" || resource.type === "run")).toEqual([]);
    await turn(`确认流程任务 ${view.tasks[0]!.id}。按已经审阅的版本、顺序和交接关系生成可编辑 Workflow 草稿，暂时不运行。`);
    const workflowId = view.resources.find(resource => resource.type === "workflow")?.id;
    expect(workflowId).toBeDefined();
    let draft = await qa.api<WorkflowDraft>(`/api/workflows/${workflowId}`);
    expect(draft.nodes.map(node => node.type).sort()).toEqual(["start", "end", ...stages.map(() => "agent")].sort());

    for (const [text, withApproval] of [["Orbit-QA-A17|件数=120", false], ["Orbit-QA-B29|件数=37", false], ["Orbit-QA-C41|件数=58", true]] as const) {
      if (withApproval) {
        // 工作台的流程设计工具暂不生成审批节点，走画布使用的草稿保存 API 插入审批。
        const definition = builtinNodeRegistry.get("human-approval")!;
        const config = definition.createDefaultConfig();
        const source = draft.nodes.find(node => node.kind === "builtin" && node.type === "agent" && node.config.agentVersionId === versions[2]!.id);
        const target = draft.nodes.find(node => node.kind === "builtin" && node.type === "agent" && node.config.agentVersionId === versions[3]!.id);
        const link = draft.edges.find(edge => edge.source.nodeId === source?.id && edge.target.nodeId === target?.id);
        expect(link).toBeDefined();
        draft = await qa.api<WorkflowDraft>(`/api/workflows/${workflowId}`, { expectedRevision: draft.revision, draft: {
          ...draft,
          nodes: [...draft.nodes, { id: "qa-approval", kind: "builtin", type: "human-approval", version: definition.version,
            position: { x: 0, y: 100 }, label: "工单人工核验", config, ports: definition.createPorts(config) }],
          edges: [...draft.edges.filter(edge => edge.id !== link!.id),
            { id: "qa-before-approval", source: link!.source, target: { nodeId: "qa-approval", portId: "in" }, status: "valid" },
            { id: "qa-after-approval", source: { nodeId: "qa-approval", portId: "approved" }, target: link!.target, status: "valid" }],
        } }, "PUT");
      }
      const existingRuns = view.resources.filter(resource => resource.type === "run").map(resource => resource.id);
      await turn(`读取工单工作流 ${workflowId} 的最新草稿，只试跑一次，公开输入 ${JSON.stringify({ text })}。`);
      const runs = view.resources.filter(resource => resource.type === "run" && !existingRuns.includes(resource.id));
      expect(runs).toHaveLength(1);
      const runId = runs[0]!.id;
      const runPath = `/api/workflow-runs/${runId}`;
      let run!: WorkflowRunSnapshot;
      let beforeApproval: WorkflowRunSnapshot | undefined;
      if (withApproval) {
        await vi.waitFor(async () => {
          run = await qa.api(runPath);
          expect(["waiting", "succeeded", "failed", "cancelled"]).toContain(run.status);
        }, { timeout: 90000, interval: 300 });
        expect(run, JSON.stringify(run.error)).toMatchObject({ status: "waiting", waiting: { nodeId: "qa-approval" } });
        beforeApproval = run;
        const interruptId = run.waiting?.waiting?.interruptId;
        expect(interruptId).toBeDefined();
        for (const version of versions.slice(3)) {
          const node = draft.nodes.find(node => node.kind === "builtin" && node.type === "agent" && node.config.agentVersionId === version.id);
          expect(node).toBeDefined();
          expect(run.nodeRuns[node!.id]).toMatchObject({ status: "pending", attempt: 0 });
        }
        const beforeChildren = Object.values(beforeApproval.childRuns ?? {});
        expect(beforeChildren.map(child => child.agentVersion?.id).sort()).toEqual(versions.slice(0, 3).map(version => version.id).sort());
        const waitingAt = Date.now();
        await qa.restartAgent();
        const restored = await qa.api<WorkflowRunSnapshot>(runPath);
        expect(restored).toMatchObject({ id: runId, nativeRunId: beforeApproval.nativeRunId, status: "waiting",
          waiting: beforeApproval.waiting, childRuns: beforeApproval.childRuns });
        await delay(Math.max(0, 60000 - (Date.now() - waitingAt)));
        expect(await qa.api(runPath)).toMatchObject({ id: runId, status: "waiting", waiting: beforeApproval.waiting });
        const decision = { interruptId, action: "approve", data: {}, idempotencyKey: crypto.randomUUID() };
        await qa.api(`${runPath}/resume`, decision);
        expect(await qa.api(`${runPath}/resume`, decision)).toMatchObject({ id: runId });
        console.log("WORKBENCH_LONG_APPROVAL", JSON.stringify({ runId, waitedMs: Date.now() - waitingAt, completedChildren: beforeChildren.length }));
      }
      await vi.waitFor(async () => {
        run = await qa.api(runPath);
        expect(["succeeded", "failed", "cancelled"]).toContain(run.status);
      }, { timeout: 90000, interval: 300 });
      const children = Object.values(run.childRuns ?? {});
      console.log("WORKBENCH_LONG_RUN", JSON.stringify({ runId, status: run.status, error: run.error, output: run.output,
        durationMs: (run.finishedAt ?? 0) - (run.startedAt ?? 0), nodeTimings: Object.values(run.nodeRuns).map(({ nodeId, status, durationMs }) => ({ nodeId, status, durationMs })), children: children.length }));
      expect(run.status).toBe("succeeded");
      expect(run.inputs).toEqual({ text });
      expect(children).toHaveLength(stages.length);
      expect(new Set(children.map(child => child.childRunId)).size).toBe(stages.length);
      let previousText = text;
      for (const [index, stage] of stages.entries()) {
        const child = children.find(item => item.agentVersion?.id === versions[index]!.id);
        expect(child).toMatchObject({ status: "succeeded" });
        const node = run.nodeRuns[child!.parentNodeId];
        expect(node).toMatchObject({ status: "succeeded", attempt: 1, input: { text: previousText } });
        previousText += `>${stage}`;
        expect(node?.output?.result).toEqual({ text: previousText });
      }
      expect(run.output).toEqual({ text: previousText });
      if (beforeApproval) {
        expect(run.nativeRunId).toBe(beforeApproval.nativeRunId);
        expect(run.childRuns).toMatchObject(beforeApproval.childRuns ?? {});
        for (const child of Object.values(beforeApproval.childRuns ?? {})) {
          expect(run.nodeRuns[child.parentNodeId]).toEqual(beforeApproval.nodeRuns[child.parentNodeId]);
        }
      }
      const query = await turn(`帮我读取刚才运行 ${runId} 的真实记录，给出实际状态和最终 text。只查询。`);
      expect(query).toEqual(expect.arrayContaining([expect.objectContaining({ tool: "get_run", status: "succeeded",
        result: expect.objectContaining({ run: expect.objectContaining({ id: runId, status: "succeeded", output: run.output }) }) })]));
      expect(view.turns.at(-1)?.reply).toContain(previousText);
      expect(view.resources.filter(resource => resource.type === "run")).toHaveLength(existingRuns.length + 1);
    }
    expect((await qa.api<WorkflowDraft>(`/api/workflows/${workflowId}`)).revision).toBe(draft.revision);
    expect((await qa.api<{ agents: unknown[] }>("/api/agents")).agents).toHaveLength(stages.length);
    console.log("WORKBENCH_LONG_RESULT", JSON.stringify({ sessionId: view.id, workflowId, turns: view.turns.length, durationMs: Date.now() - startedAt }));
  } finally {
    await qa.close();
  }
}, 700000);
