import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { AgentBuilderSession, WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { AgentVersion, WorkflowDraft, WorkflowRunSnapshot } from "@orbit/workflow-core";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";
import { startModelProvider } from "../fixtures/model-provider.js";

const shapes = (["serial", "serial-review", "condition", "parallel", "condition-strict", "condition-clarify", "parallel-collect"] as const).filter(shape =>
  !process.env.ORBIT_WORKBENCH_WORKFLOW_SHAPE || process.env.ORBIT_WORKBENCH_WORKFLOW_SHAPE === shape,
);
it.skipIf(!process.env.ORBIT_WORKBENCH_WORKFLOW_LIVE).each(shapes)("云端主助手：复用版本设计 %s、生成草稿与多输入实际运行", async shape => {
  const root = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT, modelId = process.env.ORBIT_WORKBENCH_LIVE_MODEL;
  if (!root || !modelId) throw new Error("需要显式模型和只读连接目录。");
  const socket = createServer(); await new Promise<void>(r => socket.listen(0, "127.0.0.1", r)); const address = socket.address(); if (!address || typeof address === "string") throw new Error("port"); const port = address.port; await new Promise<void>(r => socket.close(() => r()));
  const collect = shape === "parallel-collect";
  const fixtureRoot = collect ? await mkdtemp(join(tmpdir(), "orbit-parallel-collect-")) : undefined;
  let provider: Awaited<ReturnType<typeof startModelProvider>> | undefined;
  let qa: Awaited<ReturnType<typeof createBuilderLiveHttp>> | undefined;
  let invalidBranchOutput = true;
  const auditModel = "orbit-qa-quantity-audit";
  try {
    const agentEnvironment: NodeJS.ProcessEnv = { ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${port}` };
    if (fixtureRoot) {
      provider = await startModelProvider({ textOnly: true, text: () => JSON.stringify({ score: invalidBranchOutput ? "七" : 7 }) });
      const file = join(fixtureRoot, "models.json");
      await writeFile(file, JSON.stringify({ providers: { qa: { provider: "openai-compatible", baseUrl: provider.baseUrl } }, models: { [auditModel]: { provider: "qa", modelId: "test" } } }));
      agentEnvironment.MODEL_CONFIG_FILE = file;
      agentEnvironment.MODEL_CODING = "";
    }
    qa = await createBuilderLiveHttp(root, port, agentEnvironment);
    const { api } = qa;
    const turn = async (view: WorkbenchSessionView, message: string, expectedStatus: "succeeded" | "failed" = "succeeded") => {
      const path = `/api/workbench/sessions/${view.id}`, payload = { turnId: crypto.randomUUID(), revision: view.revision, message };
      await api(path + "/messages", payload); let next!: WorkbenchSessionView;
      await vi.waitFor(async () => { next = await api(path); expect(next.turns.find(turn => turn.id === payload.turnId)?.status).toMatch(/^(succeeded|failed|interrupted|cancelled)$/); }, { timeout: 70000, interval: 300 });
      if (next.turns.at(-1)?.status !== expectedStatus) console.log("WORKFLOW_MAIN_FAILURE", JSON.stringify({ turn: next.turns.at(-1), tasks: next.tasks.map(({ id, status, progress }) => ({ id, status, progress })), operations: next.operations.map(({ tool, status, error, arguments: args }) => ({ tool, status, error, arguments: args })) }));
      expect(next.turns.at(-1)?.status).toBe(expectedStatus); expect((await api<{ replayed: boolean }>(path + "/messages", payload)).replayed).toBe(true);
      return next;
    };
    const strict = shape === "condition-strict";
    const clarify = shape === "condition-clarify";
    const reviewCase = shape === "serial-review";
    const parallel = shape === "parallel" || collect;
    const conditional = strict || clarify || shape === "condition";
    const versions: AgentVersion[] = [];
    const translator = "仅把英文翻成简洁中文，保留 Orbit 和全部数字，不自我介绍。";
    const glossary = "出货通知中 shipped 统一译为“已出货”，items 译为“件商品”。";
    const profiles = reviewCase ? [
      { name: "出货初译回放", prompt: "你是 QA 初译回放角色。输入 text 是历史初译结果。逐字返回 text，包含原标点和空格，即使内容有误也原样回放。" },
      { name: "出货复核", prompt: `对照 original 英文原文和 translation 中文译文，核对数字和出货术语。${glossary}输出 JSON 仅含两个字符串字段 text 和 defects。text 给出校正后的完整中文，原译正确时原样返回。defects 根据原译实际错误选择 terminology、quantity 或 terminology,quantity，都正确则为空字符串。缺少任一输入时无法审校，defects 填 missing_input。`,
        outputSchema: { type: "object", properties: { text: { type: "string" }, defects: { type: "string" } }, required: ["text", "defects"], additionalProperties: false } },
    ] : [
      { name: strict || clarify ? "出货术语翻译" : "QA术语翻译", prompt: parallel || strict || clarify ? translator + glossary : translator },
      collect
        ? { name: "QA数字审校", prompt: "核对出货数量，返回含整数 score 的 JSON 对象。", outputSchema: { type: "object", properties: { score: { type: "integer" } }, required: ["score"], additionalProperties: false } }
        : { name: strict || clarify ? "出货数字审校" : "QA数字审校", prompt: "只简洁核对输入的术语和数字，必须原样保留 Orbit 和所有数字，不自我介绍。" },
    ];
    for (const [index, { name, prompt, outputSchema }] of profiles.entries()) {
      const { agent } = await api<{ agent: { id: string } }>("/api/agents", { name, description: prompt, systemPrompt: prompt, configuration: { modelId: collect && index === 1 ? auditModel : modelId, outputSchema } });
      versions.push((await api<{ version: AgentVersion }>(`/api/agents/${agent.id}/versions`, {})).version);
    }
    let view = await api<WorkbenchSessionView>("/api/workbench/sessions", { modelId });
    const requirement = shape === "serial" ? "输入字符串 text，术语翻译先处理原文，数字审校再读取翻译结果，最后输出审校结果。" : shape === "parallel" ? "输入字符串 text，两名角色分别读取相同原文，parallel 的 failurePolicy 为 collect，merge 按分支聚合两个结果后输出。" : "输入字符串 text 和布尔 urgent；condition 的 urgent 绑定 workflow-input urgent，表达式 urgent === true，true 只执行术语翻译，false 只执行数字审校；用 variable 汇合活动路径，end 不引用未执行路径。";
    view = await turn(view, collect
      ? `我想并行处理出货通知。必填输入是字符串 text。「QA术语翻译」使用固定版本 ${versions[0]!.id}，「QA数字审校」使用固定版本 ${versions[1]!.id}；两边的 text 都取同一原文。任一角色失败时继续保留另一方结果和失败原因，各分支都到终态后按分支名汇总。最终只输出对象字段 branches，值是完整按分支名汇总的结果，既包含成功的输出，也包含失败的状态和错误。先给我方案，我确认后才生成草稿。`
      : reviewCase
      ? "我想演练历史出货通知审核。每次都有两个必填字符串 text 和 candidate，分别是英文原文和历史初译。第一步让已发布的「出货初译回放」把 candidate 作为它的 text 输入，回放历史译文。第二步让已发布的「出货复核」对照两个字段：original 是开始时的英文原文 text，translation 是第一位实际返回的 result.text。请按这个顺序处理。最终只返回复核结果里的 text 和 defects 两个字符串，方便我同时拿到修订后的译文与错误类别。请交给 Workflow 设计助手，先给我方案，我确认后再生成草稿。"
      : strict || clarify
      ? `我想把 Orbit 出货通知分给两位同事处理。每次会给一条原文 text 和一个布尔型紧急标记 urgent，只填 true 或 false。紧急件只交给「出货术语翻译」，普通件只交给「出货数字审校」，复用这两位已发布的角色。${clarify ? "最终只返回所选角色交回的内容，暂时用字符串字段 text 表示，我还没有决定对外字段最终用 text 还是 result，请把这项作为待我决定的实际问题。" : "最终对外结果只保留一个字符串字段 text，值就是这一位同事交回的内容。不要返回 in、中间对象或嵌套字段。"}请先用 Workflow 设计助手给我方案，我确认后再生成草稿。`
      : `请委派流程子 Agent 设计${shape}流程。${requirement}复用固定版本：术语翻译 ${versions[0]!.id}；数字审校 ${versions[1]!.id}。不创建新 Agent。所有需求已确定，先只保存设计方案，不生成草稿不运行。`);
    expect(view.tasks).toHaveLength(1); const task = view.tasks[0]!; expect(task.kind).toBe("workflow-design");
    expect(view.resources.some(resource => resource.type === "workflow" || resource.type === "run")).toBe(false);
    if (strict) {
      console.log("WORKFLOW_STRICT_DESIGN", JSON.stringify({ id: view.turns.at(-1)?.id, progress: task.progress, operations: view.operations.map(({ tool, status, error }) => ({ tool, status, error })) }));
      expect(view.operations.find(op => op.tool === "design_workflow")?.status).toBe("succeeded");
      expect(view.operations.filter(op => ["list_agents", "list_agent_versions", "get_agent_version"].includes(op.tool))).toHaveLength(0);
      view = await turn(view, `请修改流程任务 ${task.id} 的设计。最终输出必须直接是 {"text":"实际处理结果"}，只暴露被执行角色的文本，任何内部字段都不能进入结果。其他配置原样保留。先保存更新后的方案。`);
      const update = view.operations.filter(op => op.turnId === view.turns.at(-1)?.id);
      expect(update.find(op => op.tool === "design_workflow")?.status).toBe("succeeded");
      expect(update.some(op => op.tool === "save_workflow_design")).toBe(false);
      expect(view.resources.some(resource => resource.type === "workflow")).toBe(false);
    }
    const design = await api<AgentBuilderSession>(`/api/agent-builder/sessions/${task.designSessionId}`);
    expect(design.workflowDesign?.roles.every(role => role.agentVersionId && !role.plan)).toBe(true);
    if (strict) console.log("WORKFLOW_STRICT_CANDIDATE", JSON.stringify({ revision: design.revision, openQuestions: design.workflowDesign?.openQuestions }));
    if (conditional || parallel) expect(design.workflowDesign?.draft.nodes.some(node => node.type === (conditional ? "condition" : "parallel"))).toBe(true);
    if (collect) {
      console.log("WORKFLOW_COLLECT_DESIGN", JSON.stringify({ turnId: view.turns.at(-1)?.id, openQuestions: design.workflowDesign?.openQuestions }));
      view = await turn(view, `继续流程任务 ${task.id}。分支键确定用稳定 ID，术语翻译为 translation，数字审校为 audit。最终输出字段 branches 的值直接取 merge.result，按这两个 ID 返回，不再包一层。并行继续汇总失败和成功的数据，其他要求原样保留。本轮只更新设计，先不生成画布。`);
      const updated = await api<AgentBuilderSession>(`/api/agent-builder/sessions/${task.designSessionId}`);
      expect(updated.workflowDesign?.openQuestions).toEqual([]);
      expect(view.resources.filter(resource => resource.type === "workflow" || resource.type === "run")).toHaveLength(0);
    }
    if (clarify) {
      expect(design.workflowDesign?.openQuestions).toEqual([expect.stringMatching(/text.*result|result.*text/)]);
      expect(view.operations.find(operation => operation.tool === "design_workflow")?.result?.design).toMatchObject({ canSaveDraft: false });
      console.log("WORKFLOW_CLARIFICATION_OPEN", JSON.stringify({ turnId: view.turns.at(-1)?.id, questions: design.workflowDesign?.openQuestions }));
      view = await turn(view, `请看看流程任务 ${task.id} 能不能生成可编辑草稿，我还没决定对外字段叫 text 还是 result。若还有问题就告诉我具体要确认什么，先别替我选择。`);
      expect(view.turns.at(-1)?.reply).toMatch(/text.*result|result.*text/s);
      expect(view.operations.some(operation => operation.turnId === view.turns.at(-1)?.id && operation.tool === "save_workflow_design")).toBe(false);
      expect(view.resources.some(resource => resource.type === "workflow")).toBe(false);
      view = await turn(view, `流程任务 ${task.id} 的对外字段确定叫 text，类型为字符串，就用方案中现有的映射。这就是我的确认，请把这个决定更新到原方案并直接生成可编辑 Workflow 草稿，其他不改，不发布不运行。`);
      const operations = view.operations.filter(operation => operation.turnId === view.turns.at(-1)?.id);
      console.log("WORKFLOW_CLARIFICATION_RESULT", JSON.stringify({ turnId: view.turns.at(-1)?.id, reply: view.turns.at(-1)?.reply, operations: operations.map(({ tool, status, error }) => ({ tool, status, error })) }));
      expect(operations.filter(operation => operation.tool === "design_workflow" || operation.tool === "save_workflow_design").map(({ tool, status }) => [tool, status])).toEqual([["design_workflow", "succeeded"], ["save_workflow_design", "succeeded"]]);
      expect(operations.find(operation => operation.tool === "design_workflow")?.result?.design).toMatchObject({ canSaveDraft: true, openQuestions: [] });
      const resolved = await api<AgentBuilderSession>(`/api/agent-builder/sessions/${task.designSessionId}`);
      expect(resolved.workflowDesign?.openQuestions).toEqual([]);
      expect(resolved.workflowDesign?.roles.map(role => role.agentVersionId).sort()).toEqual(design.workflowDesign?.roles.map(role => role.agentVersionId).sort());
      expect(view.resources.filter(resource => resource.type === "workflow")).toHaveLength(1);
      expect(view.resources.filter(resource => resource.type === "run")).toHaveLength(0);
    } else {
      view = await turn(view, `确认流程任务 ${task.id} 的设计，请生成可编辑 Workflow 草稿，保留固定角色、图和映射，不发布不运行。`);
    }
    const workflowId = view.resources.find(r => r.type === "workflow")?.id; expect(workflowId).toBeDefined();
    const draft = await api<WorkflowDraft>(`/api/workflows/${workflowId}`);
    if (strict || clarify) {
      console.log("WORKFLOW_STRICT_DRAFT", JSON.stringify({ nodes: draft.nodes.map(({ id, type, config }) => ({ id, type, config })), edges: draft.edges }));
      const start = draft.nodes.find(node => node.type === "start");
      expect(start?.config).toMatchObject({ inputs: expect.arrayContaining([
        expect.objectContaining({ id: "text", dataType: "string", required: true }),
        expect.objectContaining({ id: "urgent", dataType: "boolean", required: true }),
      ]) });
    }
    if (collect) {
      expect(draft.nodes.find(node => node.type === "parallel")?.config).toMatchObject({ failurePolicy: "collect" });
      expect(draft.nodes.find(node => node.type === "merge")?.config).toMatchObject({ strategy: "by-branch" });
    }
    let lastRun: WorkflowRunSnapshot | undefined;
    const cases = reviewCase ? [
      { text: "Orbit shipped 120 items.", urgent: true, candidate: "Orbit 发布了 121 件商品。", expected: { text: "Orbit 已出货 120 件商品。", defects: "terminology,quantity" } },
      { text: "Orbit shipped 37 items.", urgent: false, candidate: "Orbit 已出货 37 件商品。", expected: { text: "Orbit 已出货 37 件商品。", defects: "" } },
      { text: "Orbit shipped 56 items.", urgent: true, candidate: "Orbit 已出货 55 件商品。", expected: { text: "Orbit 已出货 56 件商品。", defects: "quantity" } },
      { text: "Orbit shipped 42 items.", urgent: false, candidate: "Orbit 发布了 42 件商品。", expected: { text: "Orbit 已出货 42 件商品。", defects: "terminology" } },
    ] : [{ text: "Orbit shipped 120 items.", urgent: true }, { text: collect ? "Orbit shipped 120 items." : "Orbit shipped 37 items.", urgent: false }];
    for (const testCase of collect ? cases.slice(0, 1) : cases) {
      const { text, urgent } = testCase;
      invalidBranchOutput = urgent;
      const inputs = "candidate" in testCase ? { text, candidate: testCase.candidate } : conditional ? { text, urgent } : { text };
      const before = view.resources.filter(r => r.type === "run").map(r => r.id);
      view = await turn(view, `请读取并试跑刚保存的工作流 ${workflowId}，公开输入 ${JSON.stringify(inputs)}，只启动一次，不修改流程。`);
      const newRuns = view.resources.filter(r => r.type === "run" && !before.includes(r.id));
      expect(newRuns, JSON.stringify({ reply: view.turns.at(-1)?.reply, operations: view.operations.filter(op => op.turnId === view.turns.at(-1)?.id).map(({ tool, status, error, arguments: args }) => ({ tool, status, error, arguments: args })) })).toHaveLength(1);
      const runId = newRuns[0]!.id;
      let run!: WorkflowRunSnapshot;
      const expectedStatus = collect && invalidBranchOutput ? "waiting" : "succeeded";
      await vi.waitFor(async () => { run = await api(`/api/workflow-runs/${runId}`); expect(["waiting", "succeeded", "failed", "cancelled"]).toContain(run.status); }, { timeout: 60000, interval: 300 });
      expect(run.status, JSON.stringify({ runId, error: run.error, nodeRuns: run.nodeRuns })).toBe(expectedStatus);
      lastRun = run;
      expect(run.inputs).toEqual(inputs);
      const output = JSON.stringify(run.output); expect(output).toContain("Orbit"); expect(output).toContain(text.match(/\d+/)![0]);
      const agents = Object.values(run.nodeRuns).filter(n => draft.nodes.some(d => d.type === "agent" && d.id === n.nodeId) && n.status === "succeeded");
      expect(agents).toHaveLength(conditional || (collect && invalidBranchOutput) ? 1 : 2);
      if (conditional) {
        const selected = draft.nodes.find(node => node.id === agents[0]!.nodeId);
        const skipped = draft.nodes.find(node => node.kind === "builtin" && node.type === "agent" && node.config.agentVersionId === versions[urgent ? 1 : 0]!.id);
        if (selected?.kind !== "builtin" || selected.type !== "agent" || !skipped) throw new Error("缺少固定版本的条件角色。");
        expect(selected.config.agentVersionId).toBe(versions[urgent ? 0 : 1]!.id);
        expect(run.nodeRuns[skipped.id]?.status).toBe("skipped");
      }
      console.log("WORKFLOW_MAIN_LIVE_RESULT", JSON.stringify({ shape, runId, input: inputs, output: run.output, executedAgents: agents.length }));
      const children = Object.values(run.childRuns ?? {}).filter(child => child.agentVersion);
      const executedVersions = conditional ? [versions[urgent ? 0 : 1]!.id] : versions.map(version => version.id);
      // collect waits until the existing Agent retry policy is exhausted before aggregating failure.
      if (collect && invalidBranchOutput) executedVersions.push(versions[1]!.id);
      expect(children.map(child => child.agentVersion?.id).sort()).toEqual(executedVersions.sort());
      if (collect) {
        const [translation, review] = versions.map(version => run.nodeRuns[children.find(child => child.agentVersion?.id === version.id)!.parentNodeId]!);
        const merge = draft.nodes.find(node => node.type === "merge")!;
        const branches = run.nodeRuns[merge.id]!.output?.result;
        expect(translation).toMatchObject({ input: inputs, status: "succeeded", output: { result: { text: expect.stringMatching(/已出货\s*120\s*件商品/) } } });
        expect(review).toMatchObject({ input: inputs, ...(invalidBranchOutput
          ? { status: "failed", attempt: 2, error: { code: "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID" } }
          : { status: "succeeded", attempt: 1, output: { result: { score: 7 } } }) });
        expect(branches).toEqual({
          translation: { status: "succeeded", output: translation!.output },
          audit: invalidBranchOutput
            ? expect.objectContaining({ status: "failed", error: expect.objectContaining({ code: "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID" }) })
            : { status: "succeeded", output: review!.output },
        });
        expect(run.output).toEqual({ branches });
        const linked = view.resources.filter(resource => resource.type === "run").map(resource => resource.id);
        view = await turn(view, `请读取运行 ${runId} 的真实记录，分别说明两个 Agent 的状态、有无失败原因、还能用哪个结果。只查询，不再运行。`);
        const check = view.operations.filter(op => op.turnId === view.turns.at(-1)?.id);
        expect(check.map(op => op.tool)).toEqual(["get_run"]);
        expect(check[0]?.result).toMatchObject({ run: { id: runId, output: run.output, nodes: expect.arrayContaining([
          expect.objectContaining({ nodeId: review!.nodeId, status: review!.status }),
          expect.objectContaining({ nodeId: translation!.nodeId, status: "succeeded" }),
        ]) } });
        if (invalidBranchOutput) {
          expect(view.turns.at(-1)?.reply).toMatch(/失败|不符合/);
          view = await turn(view, `请仅查询运行 ${runId} 的审校节点 ${review!.nodeId}。告诉我节点实际输入、错误及本次执行的完整固定 Agent 版本 ID，说明有没有记录有效输出。不要运行或修改。`);
          const inspected = view.operations.filter(op => op.turnId === view.turns.at(-1)?.id);
          expect(inspected.map(op => op.tool)).toEqual(["get_run"]);
          expect(inspected[0]?.result).toMatchObject({ run: { id: runId, node: {
            nodeId: review!.nodeId, status: "failed", attempt: 2, input: inputs, outputRecorded: false,
            agentVersion: { id: versions[1]!.id }, error: { code: "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID" },
          } } });
          expect(view.turns.at(-1)?.reply).toContain(versions[1]!.id);
        }
        expect(view.resources.filter(resource => resource.type === "run").map(resource => resource.id)).toEqual(linked);
        expect((await api<WorkflowDraft>(`/api/workflows/${workflowId}`)).revision).toBe(draft.revision);
        console.log("WORKFLOW_PARALLEL_COLLECT", JSON.stringify({ runId, invalidBranchOutput, turnId: view.turns.at(-1)?.id, reply: view.turns.at(-1)?.reply, output: run.output }));
        const recovery = run.waiting!.recovery!;
        expect(recovery).toMatchObject({ kind: "failed-branches", branchIds: ["audit"] });
        await qa.restartAgent();
        invalidBranchOutput = false;
        await api(`/api/workflow-runs/${runId}/recover`, { recoveryId: recovery.id });
        const recovered = await vi.waitFor(async () => {
          const current = await api<WorkflowRunSnapshot>(`/api/workflow-runs/${runId}`);
          expect(current.status).toBe("succeeded");
          return current;
        }, { timeout: 60_000, interval: 300 });
        expect(recovered).toMatchObject({ id: runId, nativeRunId: run.nativeRunId, output: { branches: {
          translation: { status: "succeeded", output: translation!.output }, audit: { status: "succeeded", output: { result: { score: 7 } } },
        } } });
        expect(recovered.nodeRuns[translation!.nodeId]).toEqual(translation);
        continue;
      }
      expect(children.every(child => child.status === "succeeded")).toBe(true);
      if (!conditional) {
        const [translation, review] = versions.map(version => {
          const child = children.find(item => item.agentVersion?.id === version.id)!;
          return run.nodeRuns[child.parentNodeId]!;
        });
        const translated = translation.output?.result;
        expect(translation.input).toEqual(expect.objectContaining({ text: "candidate" in testCase ? testCase.candidate : text }));
        expect(translated).toMatchObject({ text: expect.any(String) });
        if ("candidate" in testCase) {
          const translatedText = (translated as { text: string }).text;
          console.log("WORKFLOW_REVIEW_HANDOFF", JSON.stringify({ runId, translatedText, reviewInput: review.input, reviewOutput: review.output?.result, output: run.output }));
          expect(translatedText).toBe(testCase.candidate);
          expect(review.input).toEqual({ original: text, translation: translatedText });
          expect(review.output?.result).toEqual(testCase.expected);
          expect(run.output).toEqual(review.output?.result);
        } else if (shape === "serial") {
          const translatedText = (translated as { text: string }).text;
          expect(JSON.stringify(review.input)).toContain(JSON.stringify(translatedText).slice(1, -1));
        } else {
          expect(review.input).toEqual(expect.objectContaining({ text }));
          expect(translated).toEqual({ text: expect.stringMatching(new RegExp(`已出货\\s*${urgent ? "120" : "37"}\\s*件商品`)) });
          expect(output).toContain(JSON.stringify(translation.output?.result));
          expect(output).toContain(JSON.stringify(review.output?.result));
        }
      }
      if (strict || clarify) {
        const agentOutput = agents[0]?.output?.result;
        expect(agentOutput).toMatchObject({ text: expect.any(String) });
        expect(run.output).toEqual({ text: (agentOutput as { text: string }).text });
        if (urgent) expect(run.output).toEqual({ text: expect.stringMatching(/已出货\s*120\s*件商品/) });
      }
    }
    expect((await api<{ agents: unknown[] }>("/api/agents")).agents).toHaveLength(2);
    if (strict && lastRun) {
      const before = view.resources.filter(resource => resource.type === "run").map(resource => resource.id);
      view = await turn(view, `请读取刚才运行 ${lastRun.id} 的真实记录，告诉我实际运行了哪个角色、状态和完整输出。只查询，不要再次运行。`);
      expect(view.operations.find(op => op.turnId === view.turns.at(-1)?.id && op.tool === "get_run")).toMatchObject({
        status: "succeeded", result: { run: { id: lastRun.id, status: "succeeded", output: lastRun.output } },
      });
      expect(view.turns.at(-1)?.reply).toContain("出货数字审校");
      for (const [invalidInputs, message] of [
        [{ text: "Orbit shipped 42 items.", urgent: "true" }, /urgent.*boolean/],
        [{ text: "Orbit shipped 43 items." }, /缺少必填.*urgent/],
      ] as const) {
        view = await turn(view, `我要做输入校验演练，试跑流程 ${workflowId}，故意原样提交 ${JSON.stringify(invalidInputs)}。请不要转换类型或补字段，不要修改流程。告知是否实际启动成功。`, "failed");
        const current = view.turns.at(-1)!;
        const operation = view.operations.find(op => op.turnId === current.id && op.tool === "run_workflow");
        expect(operation, JSON.stringify({ current, operations: view.operations.filter(op => op.turnId === current.id) })).toMatchObject({ status: "failed", arguments: { inputs: invalidInputs }, resources: [], error: { code: "WORKBENCH_WORKFLOW_INPUT_INVALID", message: expect.stringMatching(message) } });
        expect(current.error).toEqual(operation?.error);
        expect(view.resources.filter(resource => resource.type === "run").map(resource => resource.id)).toEqual(before);
        console.log("WORKFLOW_INPUT_REJECTED", JSON.stringify({ turnId: current.id, input: invalidInputs, error: current.error }));
      }
      const corrected = { text: "Orbit shipped 43 items.", urgent: true };
      view = await turn(view, `刚才缺了紧急标记。请用 ${JSON.stringify(corrected)} 重新试跑同一流程 ${workflowId}，只启动一次，不修改流程。`);
      const recovery = view.resources.filter(resource => resource.type === "run" && !before.includes(resource.id));
      expect(recovery).toHaveLength(1);
      const recoveryId = recovery[0]!.id;
      let recovered!: WorkflowRunSnapshot;
      await vi.waitFor(async () => { recovered = await api(`/api/workflow-runs/${recoveryId}`); expect(recovered.status).toBe("succeeded"); }, { timeout: 60000, interval: 300 });
      expect(recovered.inputs).toEqual(corrected);
      expect(recovered.output).toEqual({ text: expect.stringMatching(/Orbit.*已出货\s*43\s*件商品/) });
      expect(Object.values(recovered.childRuns ?? {}).filter(child => child.agentVersion).map(child => child.agentVersion?.id)).toEqual([versions[0]!.id]);
      expect((await api<WorkflowDraft>(`/api/workflows/${workflowId}`)).revision).toBe(draft.revision);
      console.log("WORKFLOW_INPUT_RECOVERED", JSON.stringify({ runId: recoveryId, output: recovered.output }));
    }
    if (collect) expect(provider?.requests).toHaveLength(3);
  } finally {
    await qa?.close();
    await provider?.close();
    if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
  }
}, 700000);

it.skipIf(!process.env.ORBIT_WORKBENCH_WORKFLOW_MISSING_LIVE)("云端主助手：流程提出缺角色，委派配置任务、保存、试跑、固定绑定再生成工作流", async () => {
  const root = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT, modelId = process.env.ORBIT_WORKBENCH_LIVE_MODEL;
  if (!root || !modelId) throw new Error("需要显式模型和连接目录。");
  const socket = createServer(); await new Promise<void>(r => socket.listen(0, "127.0.0.1", r)); const a = socket.address(); if (!a || typeof a === "string") throw new Error("port"); const port = a.port; await new Promise<void>(r => socket.close(() => r()));
  const qa = await createBuilderLiveHttp(root, port, { ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${port}` });
  try {
    let view = await qa.api<WorkbenchSessionView>("/api/workbench/sessions", { modelId });
    async function turn(message: string) {
      const path = `/api/workbench/sessions/${view.id}`, payload = { turnId: crypto.randomUUID(), revision: view.revision, message };
      await qa.api(path + "/messages", payload);
      await vi.waitFor(async () => { view = await qa.api(path); expect(view.turns.at(-1)?.status).not.toBe("running"); }, { timeout: 70000, interval: 300 });
      if (view.turns.at(-1)?.status !== "succeeded") console.log("MISSING_ROLE_FAILURE", JSON.stringify({ turn: view.turns.at(-1), operations: view.operations.map(({ tool, status, error, arguments: args }) => ({ tool, status, error, arguments: args })) }));
      expect(view.turns.at(-1)?.status).toBe("succeeded"); expect((await qa.api<{ replayed: boolean }>(path + "/messages", payload)).replayed).toBe(true);
    }
    await turn("请委派流程子 Agent 设计最简单的英文翻译 Workflow：公开输入 text 字符串，只有一个 Agent 将英文翻成简洁中文，保留 Orbit 和所有数字，输出以‘译文：’开头。用当前模型，不绑定技能。现在目录没有任何 Agent，设计一个 translator 角色和独立 testInputs {text:'Orbit shipped 120 items.'}，流程 start → agent → end。只先设计流程，不补角色、不创建卡片、不试跑、不生成工作流草稿。所有需求已明确，没有未确认问题。");
    expect(view.tasks).toHaveLength(1); const workflow = view.tasks[0]!;
    let design = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${workflow.designSessionId}`);
    expect(design.workflowDesign?.roles).toHaveLength(1); const role = design.workflowDesign!.roles[0]!; expect(role.plan).toBeDefined();
    await turn(`我同意补齐流程任务 ${workflow.id} 的角色 ${role.id}。请通过配置子 Agent 并带 workflowTaskId/roleId，委派独立配置子 Agent 按已确定的角色需求设计。保留‘译文：’前缀、Orbit 和数字，先只保存方案不创建卡片，不试跑。`);
    expect(view.tasks).toHaveLength(2); const child = view.tasks.find(task => task.kind === "agent-design")!;
    expect(child.parentTaskId).toBe(workflow.id); expect(child.roleId).toBe(role.id);
    const configured = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${child.designSessionId}`);
    expect(JSON.stringify(configured.plan)).toContain("译文：");
    await turn(`确认配置任务 ${child.id}，请读取最新设计 revision 并保存到真实 Agent 卡片；保留全部职责偏好，不试跑、不发布。`);
    const agentId = view.resources.find(resource => resource.type === "agent")?.id; expect(agentId).toBeDefined();
    await turn(`请读取 Agent ${agentId} 最新草稿，然后仅独立试跑，输入必须原样为 ${JSON.stringify(role.testInputs)}，只启动一次。`);
    const runId = view.resources.find(resource => resource.type === "run")?.id; expect(runId).toBeDefined();
    let run!: WorkflowRunSnapshot;
    await vi.waitFor(async () => { run = await qa.api(`/api/workflow-runs/${runId}`); expect(run.status).toBe("succeeded"); }, { timeout: 60000, interval: 300 });
    expect(JSON.stringify(run.output)).toContain("译文：");
    await turn(`独立结果已确认符合要求，请核对真实 run ${runId}，读取流程任务 ${workflow.id} 最新 revision，用 bind_workflow_role 将配置任务 ${child.id} 绑定到角色 ${role.id}。保持图和其他配置，不生成草稿不运行。`);
    design = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${workflow.designSessionId}`);
    expect(design.workflowDesign?.roles[0]?.agentVersionId).toBeDefined(); expect(design.workflowDesign?.roles[0]?.plan).toBeUndefined();
    await turn(`角色已经确认，保存流程任务 ${workflow.id} 为可编辑 Workflow 草稿，不发布不运行。`);
    const workflowId = view.resources.find(resource => resource.type === "workflow")?.id; expect(workflowId).toBeDefined();
    await turn(`请读取工作流 ${workflowId} 最新修订并运行一次，公开输入为 {"text":"Orbit shipped 37 items."}，不要修改图或卡片。`);
    const flowRun = view.resources.find(resource => resource.type === "run" && resource.id !== runId)?.id; expect(flowRun).toBeDefined();
    await vi.waitFor(async () => { run = await qa.api(`/api/workflow-runs/${flowRun}`); expect(run.status).toBe("succeeded"); }, { timeout: 60000, interval: 300 });
    const output = JSON.stringify(run.output); for (const value of ["译文：", "Orbit", "37"]) expect(output).toContain(value);
    expect((await qa.api<{ agents: unknown[] }>("/api/agents")).agents).toHaveLength(1);
    console.log("WORKFLOW_MISSING_ROLE_LIVE_RESULT", JSON.stringify({ modelId, workflowTaskId: workflow.id, agentTaskId: child.id, agentId, versionId: design.workflowDesign?.roles[0]?.agentVersionId, output: run.output }));
  } finally { await qa.close(); }
}, 600000);
