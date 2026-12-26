import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentBuilderSession, WorkbenchFile, WorkbenchSessionView } from "@orbit/runtime-contracts";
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
  let confirmWorkflow = false;
  let workflowDesign = builderWorkflowFixture("qa-native", "parallel");
  const workflowInputs = { text: "Orbit shipped 37 items.\nReference: ORB-0037." };
  const repairPrompt = "审校出货通知中的数量和编号，把结论写入字符串字段 text。";
  const translation = "译文：Orbit 已出货 37 件。";
  const audit = "审校：数量 37 件，编号 ORB-0037。";
  const publishedVersions: string[] = [];
  let cancelDesign = false;
  let startedChild = false;
  let output = "";
  const provider = await startModelProvider({
    repeatTool: true,
    selectTool: body => {
      const messages: Array<{ role: string; content: string }> = body.messages;
      const lastUser = messages.findLastIndex(message => message.role === "user");
      const replies = messages.slice(lastUser + 1).filter(message => message.role === "tool");
      const names = body.tools?.map((tool: { function: { name: string } }) => tool.function.name) ?? [];
      if (replies.length > 0) {
        if (names.includes("update_workflow_design") && replies.length === 1 && replies[0]!.content.includes('"type":"parallel"')) {
          return { name: "update_workflow_design", input: { design: workflowDesign } };
        }
        if (names.includes("agent-builder") && confirmWorkflow && replies.length === 1) {
          const decision = JSON.parse(replies[0]!.content);
          if (decision.design?.canSaveDraft) return { name: "save_workflow_design", input: { taskId: decision.taskId, revision: decision.revision } };
        }
        return;
      }
      if (names.includes("agent-builder") || names.includes("rerun_workflow")) return mainTool;
      if (names.includes("update_workflow_design")) {
        const update = body.tools.find((tool: { function: { name: string } }) => tool.function.name === "update_workflow_design");
        if (update.function.parameters.properties.design.properties?.steps) return { name: "read_workflow_components", input: { types: ["parallel", "merge"] } };
        return { name: "update_workflow_design", input: { design: workflowDesign } };
      }
      if (names.includes("update_agent_plan")) return { name: "update_agent_plan", input: patch };
    },
    text: body => {
      const prompt = JSON.stringify(body.messages);
      if (body.messages.some((message: { role: string; content: string }) => message.role === "system" && message.content.includes("你只归纳历史设计资料"))) {
        return JSON.stringify({ summary: "并行出货流程保留翻译分支，审校按实测结果修复。", confirmedConstraintIds: [], openQuestionIds: [] });
      }
      if (prompt.includes("Orbit 工作台主助手")) {
        const receipt = body.messages.at(-1);
        if (mainTool?.name === "get_run" && receipt?.role === "tool") {
          const node = JSON.parse(receipt.content).result?.run?.node;
          if (node) return `节点 ${node.label} 执行状态 ${node.status}，固定版本 ${node.agentVersion?.id}，输入 ${JSON.stringify(node.input)}，错误 ${node.error?.code}。`;
        }
        return "请检查当前结果。";
      }
      if (cancelDesign && body.tools?.length) { startedChild = true; provider.state.hold = true; }
      if (prompt.includes("update_workflow_design")) return "流程方案已更新，请确认。";
      if (prompt.includes("update_agent_plan")) return "配置已更新，请确认。";
      if (!prompt.includes("ORB-0037")) return JSON.stringify({ text: output });
      if (prompt.includes("提取明确承诺")) return JSON.stringify({ text: 7 });
      return JSON.stringify({ text: prompt.includes(repairPrompt) ? audit : translation });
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
    async function turn(current: WorkbenchSessionView, message: string, status: "succeeded" | "failed" = "succeeded", fileIds?: string[]) {
      const path = `/api/workbench/sessions/${current.id}/messages`;
      const payload = { turnId: randomUUID(), revision: current.revision, message, fileIds };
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
    // 让同一业务对话的早期历史足够长，后续通过真实 HTTP 验证归纳落盘。
    const goal = `复用固定版本 ${publishedVersions[0]} 和 ${publishedVersions[1]}，设计并行翻译与审校流程，先只保存方案。

这个流程给仓库运营使用。我们每天下班前会收到英文出货通知，原文件由调度员在对话上传。一般包含客户简称、货物名称、出货件数和参考编号。只开放一个必填字符串 text，原文完整传给两个角色，换行和编号由业务方保留。不要要求操作者把这些字段重新抄进表单。

翻译分支读取原文并返回中文文本。遇到 shipped 要结合物流场景翻译，保留客户简称、件数和参考编号。审校分支独立读取同一份原文，用文字给出对件数和参考编号的核对结果。两项工作独立执行，审校无需等待译文。保留两个固定版本，执行时不用目录里更新发布的版本。

流程结束时分别交付译文和审校结论。任一分支输出格式不对时，把该分支的失败原因留在运行记录，另一条分支的有效产物仍能看到。可以按节点查看实际收到的原文、执行状态、固定版本和错误。失败的审校节点可按既有策略再试一次，已成功的翻译节点不随它重跑。

后续如果需要改错，先在原对话读取出错那次的审校证据，再修正审校角色配置。用当时收到的出货原文独立试跑，确认输出之后再发布固定版本。画布可能已经被值班员手工改名，绑回新版本的时候只换审校节点的绑定，保留翻译版本及原有连线，并使用当前草稿的修订。

用户确认重跑时，复用原运行保存的完整输入并按修好的草稿执行。两次运行各有自己的标识。我需要能够回看旧运行时确认旧审校版本和原始错误，也能打开新运行对照替换后的结论。先给我看设计方案，我确认名称之后再生成画布。`;
    const initialRequest = provider.requests.length;
    mainTool = { name: "agent-workflow-designer", input: {} };
    flow = await turn(flow, goal);
    const [task] = flow.tasks;
    expect(flow.tasks).toHaveLength(1);
    expect(task).toMatchObject({ kind: "workflow-design", status: "awaiting_user" });
    expect(flow.resources).toEqual([]);
    const delegation = provider.requests[initialRequest]?.body.tools.find((tool: { function: { name: string } }) => tool.function.name === "agent-workflow-designer");
    expect(Object.keys(delegation?.function.parameters.properties)).toEqual(["workflowId", "continueAfterDesign"]);
    expect(flow.operations.at(-1)).toMatchObject({ tool: "design_workflow", status: "succeeded", arguments: { message: goal } });
    const childRequest = provider.requests[initialRequest + 1]?.body;
    expect(JSON.stringify(childRequest)).not.toContain("Orbit 工作台主助手");
    expect(childRequest?.messages.at(-1)).toMatchObject({ role: "user", content: goal });
    expect(JSON.stringify(childRequest?.messages)).not.toContain("上级协调目标");
    const toolNames = (body: typeof childRequest) => body?.tools.map((tool: { function: { name: string } }) => tool.function.name).sort();
    expect(toolNames(childRequest)).toEqual(["read_workflow_components", "update_workflow_design"]);
    expect(toolNames(provider.requests[initialRequest + 2]?.body)).toEqual(["read_builder_catalog", "read_workflow_components", "update_workflow_design"]);
    const designPath = `/api/agent-builder/sessions/${task!.designSessionId}`;
    const before = await api<AgentBuilderSession>(designPath);
    expect(before.operations.map(({ tool, status }) => [tool, status])).toEqual([
      ["read_workflow_components", "succeeded"], ["update_workflow_design", "succeeded"],
    ]);
    expect(before.workflowDesign?.draft.nodes.some(node => node.type === "parallel")).toBe(true);
    mainTool = { name: "agent-workflow-designer", input: { prompt: "继续修改原方案" } };
    flow = await turn(flow, "继续修改原方案", "failed");
    expect(flow.tasks.map(item => item.id)).toEqual([task!.id]);
    expect((await api<AgentBuilderSession>(designPath)).revision).toBe(before.revision);
    mainTool = { name: "agent-workflow-designer", input: { prompt: JSON.stringify({ goal, workflowId: "nonexistent-draft" }) } };
    flow = await turn(flow, "从指定的画布派生方案", "failed");
    expect(flow.operations.at(-1)).toMatchObject({ tool: "design_workflow", error: { code: "WORKBENCH_NOT_FOUND" } });
    expect(flow.tasks.map(item => item.id)).toEqual([task!.id]);
    const name = "同一任务继续修改后的名称";
    workflowDesign = { ...workflowDesign, draft: { ...workflowDesign.draft, name } };
    mainTool = { name: "agent-workflow-designer", input: { prompt: JSON.stringify({ goal: `只改名称为${name}`, taskId: task!.id }) } };
    confirmWorkflow = true;
    flow = await turn(await view(flow.id), `只改名称为${name}，确认后直接生成可编辑画布。`);
    confirmWorkflow = false;
    const operations = flow.operations.filter(operation => operation.turnId === flow.turns.at(-1)?.id);
    expect(operations.map(({ tool, status }) => [tool, status])).toEqual([["design_workflow", "succeeded"], ["save_workflow_design", "succeeded"]]);
    expect(flow.resources.filter(resource => resource.type === "workflow")).toHaveLength(1);
    expect(flow.resources.filter(resource => resource.type === "run")).toHaveLength(0);
    const after = await api<AgentBuilderSession>(designPath);
    expect(flow.tasks.map(task => task.id)).toEqual([task!.id]);
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(after.workflowDesign).toMatchObject({ roles: before.workflowDesign?.roles, draft: { name, nodes: before.workflowDesign?.draft.nodes } });
    const draftPath = `/api/workflows/${flow.resources.find(resource => resource.type === "workflow")?.id}`;
    const draft = await api<WorkflowDraft>(draftPath);
    const blank = () => api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "qa-native" });
    mainTool = { name: "agent-workflow-designer", input: { workflowId: draft.id } };
    const unmentioned = await turn(await blank(), "请设计新的出货流程。", "failed");
    expect(unmentioned.turns.at(-1)?.error?.message).toContain("本轮明确提供的 Workflow 草稿 ID");
    expect(unmentioned.tasks).toEqual([]);
    expect(unmentioned.operations).toEqual([]);
    const derivedRequest = `从草稿 ${draft.id} 派生出货流程，只保存方案。`;
    const derived = await turn(await blank(), derivedRequest);
    expect(derived.operations.at(-1)).toMatchObject({ tool: "design_workflow", status: "succeeded", arguments: { message: derivedRequest, workflowId: draft.id } });
    expect(derived.tasks[0]?.source).toMatchObject({ type: "workflow", id: draft.id });
    expect(derived.resources).toEqual([]);
    const fileResponse = await fetch(`${qa.baseUrl}/api/workbench/sessions/${flow.id}/files?name=shipping.txt`, {
      method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: workflowInputs.text,
    });
    expect(fileResponse.status).toBe(201);
    const { data: file } = await fileResponse.json() as { data: WorkbenchFile };
    const inputFiles = [{ fileId: file.id, inputKey: "text" }];
    async function runWorkflow(current: WorkbenchSessionView, revision: number, message: string, input: { inputFiles: typeof inputFiles } | { sourceRunId: string }, fileIds?: string[]) {
      mainTool = "sourceRunId" in input ? { name: "rerun_workflow", input } : { name: "run_workflow", input: { workflowId: draft.id, revision, ...input } };
      const next = await turn(current, message, "succeeded", fileIds);
      const launch = next.operations.at(-1)!;
      const runId = launch.resources.find(resource => resource.type === "run")!.id;
      const snapshot = await vi.waitFor(async () => {
        const run = await api<WorkflowRunSnapshot>(`/api/workflow-runs/${runId}`);
        expect(run.status).toBe("succeeded");
        return run;
      }, { timeout: 10_000, interval: 50 });
      return { next, snapshot };
    }
    const failed = await runWorkflow(flow, draft.revision, "用附件原文填进 text 试跑，保留并行分支结果。", { inputFiles }, [file.id]);
    flow = failed.next;
    expect(failed.snapshot.nodeRuns.review).toMatchObject({ status: "failed", attempt: 2, error: { code: "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID" } });
    expect(failed.snapshot.nodeRuns.translate).toMatchObject({ status: "succeeded", output: { result: { text: translation } } });
    const edited = await api<WorkflowDraft>(draftPath, { expectedRevision: draft.revision, draft: { ...draft, name: "画布手动修改", nodes: draft.nodes.map(node => node.id === "review" ? { ...node, label: "审校（新草稿名称）" } : node) } }, "PUT");
    mainTool = { name: "get_run", input: { runId: failed.snapshot.id, nodeId: "review" } };
    const runsBeforeRead = flow.resources.filter(resource => resource.type === "run");
    flow = await turn(flow, "打开刚才运行的审校节点，核对它实际收到的输入、固定版本、输出和失败原因。只查询。");
    const inspection = flow.operations.at(-1)!;
    const reviewNode = edited.nodes.find(node => node.id === "review");
    if (reviewNode?.kind !== "builtin" || reviewNode.type !== "agent") throw new Error("草稿应包含审校 Agent 节点。");
    const agentId = reviewNode.config.agentProfileId;
    expect(inspection).toMatchObject({ tool: "get_run", status: "succeeded", result: { run: {
      id: failed.snapshot.id, status: "succeeded", revision: draft.revision,
      node: { nodeId: "review", label: "review", status: "failed", attempt: 2,
        agentVersion: { id: publishedVersions[1], agentProfileId: agentId }, input: workflowInputs,
        outputRecorded: false, error: { code: "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID" } },
    } } });
    expect(flow.turns.at(-1)?.reply).toContain(`固定版本 ${publishedVersions[1]}，输入 ${JSON.stringify(workflowInputs)}`);
    expect(flow.resources.filter(resource => resource.type === "run")).toEqual(runsBeforeRead);
    expect(await api<WorkflowDraft>(draftPath)).toEqual(edited);

    mainTool = { name: "get_agent", input: { agentId } };
    flow = await turn(flow, "读取审校角色当前配置，准备修复刚才的输出错误。");
    const currentAgent = (flow.operations.at(-1)!.result as { agent: { id: string; revision: number } }).agent;
    mainTool = { name: "update_agent", input: { agentId: currentAgent.id, revision: currentAgent.revision, patch: { systemPrompt: repairPrompt } } };
    flow = await turn(flow, `只把审校角色的职责改成「${repairPrompt}」。`);
    const repaired = flow.operations.at(-1)!.resources.find(resource => resource.type === "agent")!;
    expect(repaired).toMatchObject({ id: agentId, revision: currentAgent.revision + 1 });
    expect(await api<WorkflowDraft>(draftPath)).toEqual(edited);
    mainTool = { name: "test_agent", input: { agentId, revision: repaired.revision, inputFiles } };
    flow = await turn(flow, "用刚才出错的那条通知附件独立试跑审校角色，原文作为 text。");
    const repairTestId = flow.operations.at(-1)!.resources.find(resource => resource.type === "run")!.id;
    await vi.waitFor(async () => {
      expect(await api<WorkflowRunSnapshot>(`/api/workflow-runs/${repairTestId}`)).toMatchObject({ status: "succeeded", nodeRuns: { agent: { input: workflowInputs } }, output: { result: { text: audit } } });
    }, { timeout: 10_000, interval: 50 });
    mainTool = { name: "get_run", input: { runId: repairTestId } };
    flow = await turn(flow, "查一下独立试跑结果，先别发版。");
    expect(flow.operations.at(-1)).toMatchObject({ tool: "get_run", result: { run: { id: repairTestId, status: "succeeded" } } });
    mainTool = { name: "publish_agent_version", input: { agentId, revision: repaired.revision, releaseNotes: "修复审校输出格式" } };
    flow = await turn(flow, "确认发布通过独立试跑的审校版本，发布说明写‘修复审校输出格式’。");
    const version = (flow.operations.at(-1)!.result as { version: { id: string } }).version;
    expect(flow.operations.at(-1)).toMatchObject({ tool: "publish_agent_version", result: { version: { agentProfileId: agentId, version: 2 } } });
    expect(version.id).not.toBe(publishedVersions[1]);
    mainTool = { name: "get_workflow", input: { workflowId: draft.id } };
    flow = await turn(flow, "读一下原流程的最新画布，保留我刚才手改的名称。");
    expect(flow.operations.at(-1)).toMatchObject({ result: { workflow: { id: draft.id, revision: edited.revision, name: edited.name } } });
    mainTool = { name: "bind_workflow_draft_agent", input: { workflowId: draft.id, revision: edited.revision, nodeId: "review", versionId: version.id, runId: repairTestId } };
    flow = await turn(flow, "将刚刚发布的版本只绑回原流程的审校节点，保留其他节点和连线。先别运行。");
    const patched = await api<WorkflowDraft>(draftPath);
    expect(patched).toEqual({ ...edited, revision: edited.revision + 1, updatedAt: patched.updatedAt, nodes: edited.nodes.map(node => node === reviewNode
      ? { ...reviewNode, config: { ...reviewNode.config, agentVersionId: version.id } } : node) });
    expect(flow.resources.filter(resource => resource.type === "workflow")).toEqual([{ type: "workflow", id: draft.id, revision: patched.revision }]);
    const recovered = await runWorkflow(flow, patched.revision, "用出错那次的完整输入在修好的原画布上再跑一遍。", { sourceRunId: failed.snapshot.id });
    flow = recovered.next;
    expect(flow.operations.at(-1)).toMatchObject({ tool: "run_workflow", result: { sourceRunId: failed.snapshot.id, revision: patched.revision } });
    expect(recovered.snapshot.id).not.toBe(failed.snapshot.id);
    expect(recovered.snapshot.inputs).toEqual(failed.snapshot.inputs);
    expect(recovered.snapshot.nodeRuns.review).toMatchObject({ status: "succeeded", output: { result: { text: audit } } });
    expect(recovered.snapshot.nodeRuns.translate?.output).toEqual(failed.snapshot.nodeRuns.translate?.output);
    expect(Object.values(recovered.snapshot.childRuns ?? {}).map(child => child.agentVersion?.id)).toEqual(expect.arrayContaining([publishedVersions[0], version.id]));
    mainTool = { name: "get_run", input: { runId: failed.snapshot.id, nodeId: "review" } };
    flow = await turn(flow, "回看旧运行的审校失败记录。");
    expect(flow.memory?.summary).toBe("并行出货流程保留翻译分支，审校按实测结果修复。");
    expect(flow.operations.at(-1)).toMatchObject({ result: { run: { revision: draft.revision, node: { agentVersion: { id: publishedVersions[1] }, status: "failed" } } } });
    mainTool = { name: "agent-workflow-designer", input: { prompt: JSON.stringify({ goal: "继续修改原方案", taskId: task!.id }) } };
    flow = await turn(await view(flow.id), "继续修改原方案", "failed");
    expect(flow.operations.at(-1)).toMatchObject({ tool: "design_workflow", status: "failed", error: { code: "WORKBENCH_CONFLICT" } });
    expect(await api<WorkflowDraft>(draftPath)).toEqual(patched);

    const changedInputs = await api<WorkflowDraft>(draftPath, { expectedRevision: patched.revision, draft: { ...patched, nodes: patched.nodes.map(node => node.kind === "builtin" && node.type === "start"
      ? { ...node, config: { inputs: [...node.config.inputs, { id: "site", name: "站点", dataType: "string", required: true }] } } : node) } }, "PUT");
    expect(changedInputs.revision).toBe(patched.revision + 1);
    const runsBeforeRejectedReplay = flow.resources.filter(resource => resource.type === "run");
    mainTool = { name: "rerun_workflow", input: { sourceRunId: failed.snapshot.id } };
    flow = await turn(flow, "请按原输入复跑。");
    const clarification = flow.turns.at(-1)!;
    expect(clarification.reply).toContain("请提供要复跑的原运行 ID");
    expect(clarification.progress?.generation.calls).toBe(0);
    expect(flow.operations.some(operation => operation.turnId === clarification.id)).toBe(false);
    expect(flow.resources.filter(resource => resource.type === "run")).toEqual(runsBeforeRejectedReplay);
    flow = await turn(flow, `还是用出错那次运行 ${failed.snapshot.id} 的输入再跑一次。`, "failed");
    expect(flow.operations.at(-1)).toMatchObject({ tool: "run_workflow", status: "failed", error: { code: "WORKBENCH_WORKFLOW_INPUT_INVALID", message: expect.stringContaining("站点") } });
    expect(flow.resources.filter(resource => resource.type === "run")).toEqual(runsBeforeRejectedReplay);

    const cancelSession = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "qa-native" });
    mainTool = { name: "test_agent", input: { agentId, revision: repaired.revision, inputFiles } };
    const rejected = await turn(cancelSession, "试跑审校角色并传入另一个会话的附件。", "failed");
    expect(rejected.operations.at(-1)).toMatchObject({ status: "failed", resources: [], error: { code: "WORKBENCH_ATTACHMENT_NOT_FOUND" } });
    expect(rejected.turns.at(-1)?.error).toMatchObject({ code: "WORKBENCH_ATTACHMENT_NOT_FOUND", message: "该会话没有已发送的附件。" });
    const turnId = randomUUID();
    mainTool = { name: "agent-builder", input: { prompt: JSON.stringify({ goal: "配置待取消助手" }) } };
    cancelDesign = true;
    await api(`/api/workbench/sessions/${cancelSession.id}/messages`, { turnId, revision: rejected.revision, message: "配置待取消助手" });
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
