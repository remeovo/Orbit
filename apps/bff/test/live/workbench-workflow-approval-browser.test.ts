import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentBuilderSession, WorkbenchSessionView } from "@orbit/runtime-contracts";
import { isTerminalWorkflowRunStatus, type AgentVersion, type WorkflowDraft, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { createBuilderLiveHttp } from "../../../agent-cli/test/fixtures/builder-live-http.js";
import { startModelProvider } from "../../../agent-cli/test/fixtures/model-provider.js";
import { createStaticWebFixture } from "../helpers/static-web-fixture.mjs";
import { cleanupFixture, listenHttp } from "../helpers/workflow-http-fixture.js";

const model = process.env.ORBIT_WORKBENCH_APPROVAL_MODEL;
const modelUrl = process.env.ORBIT_WORKBENCH_APPROVAL_MODEL_URL;
const modelId = "qa-workflow-approval";
const useFixture = process.env.ORBIT_WORKBENCH_APPROVAL_FIXTURE === "1";
const close = (server: Server) => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });

it.skipIf(!useFixture && (!model || !modelUrl)).each(["同意", "拒绝"] as const)(
  "从主对话设计 Workflow、在右栏调整并审批附件运行（%s）", async (decision) => {
  const root = await mkdtemp(join(tmpdir(), "orbit-workbench-approval-browser-"));
  const cleanup: Array<() => Promise<unknown>> = [() => rm(root, { recursive: true, force: true })];
  try {
    const models = join(root, "models.json"), connections = join(root, "connections");
    await mkdir(connections);
    const versions: AgentVersion[] = [];
    let uploadedFileId: string | undefined;
    let rejectedRunId: string | undefined;
    const fixture = useFixture ? await startModelProvider({ repeatTool: true, selectTool: body => {
      const messages: { role: string; content: string }[] = body.messages;
      const names: string[] = body.tools?.map((tool: { function: { name: string } }) => tool.function.name) ?? [];
      const last = messages.findLastIndex(message => message.role === "user");
      const goal = messages[last]?.content ?? "";
      const replies = messages.slice(last + 1).filter(message => message.role === "tool");
      if (names.includes("update_workflow_design")) {
        if (replies.length <= 1) {
          expect(JSON.stringify(messages)).toContain("已核对的固定版本");
          if (replies.length === 1) expect(replies[0]?.content).toContain("固定版本序号 1 重复");
          return { name: "update_workflow_design", input: { design: {
            format: "serial", name: "出货复核", inputs: [{ id: "text", type: "string", required: true }],
            steps: [
              { id: "translate", agent: 1, bindings: [{ key: "text", from: "text" }] },
              { id: "review", agent: replies.length ? 2 : 1, bindings: [{ key: "original", from: "input.text" }, { key: "translation", from: "translate.result.text" }] },
            ],
            approval: [{ id: "text", label: "复核文本", from: "review.result.text" }],
            outputs: [{ id: "text", type: "string", from: "review.result.text" }],
          } } };
        }
        return;
      }
      if (names.includes("rerun_workflow") && goal.includes("刚拒绝的那次") && !replies.length) return { name: "rerun_workflow", input: { sourceRunId: rejectedRunId } };
      if (!names.includes("agent-workflow-designer")) return;
      if (goal.includes("请先交给 Workflow")) {
        if (!replies.length) return { name: "agent-workflow-designer", input: {} };
        return;
      }
      expect(goal).not.toBe("生成可编辑 Workflow 草稿");
      const workflowId = /刚保存的 Workflow ([\w-]+)/.exec(goal)?.[1];
      if (!workflowId) return;
      if (!replies.length) return { name: "get_workflow", input: { workflowId } };
      if (replies.length === 1) return { name: "run_workflow", input: { workflowId, revision: JSON.parse(replies[0]!.content).result.workflow.revision,
        inputFiles: [{ fileId: uploadedFileId, inputKey: "text" }] } };
    }, text: body => {
      const prompt = JSON.stringify(body.messages);
      if (prompt.includes("你只归纳历史设计资料")) return JSON.stringify({ summary: "出货复核需人工审批。", confirmedConstraintIds: [], openQuestionIds: [] });
      if (body.tools?.length) return "请查看工作台记录。";
      return JSON.stringify({ text: "Orbit 已出货 37 件商品。参考号 ORB-0037。" });
    } }) : undefined;
    if (fixture) cleanup.push(() => fixture.close());
    await writeFile(models, JSON.stringify({ providers: { qa: { provider: "openai-compatible", baseUrl: fixture?.baseUrl ?? modelUrl } },
      models: { [modelId]: { provider: "qa", modelId: fixture ? "fixture" : model, supportsTools: true, contextWindowTokens: 24_576 } } }));
    const portProbe = createServer();
    const bffAddress = await listenHttp(portProbe);
    const port = Number(new URL(bffAddress).port);
    await close(portProbe);
    const qa = await createBuilderLiveHttp(connections, port, { MODEL_CONFIG_FILE: models, MODEL_ID: modelId, MODEL_CODING: "", ORBIT_WORKBENCH_BFF_URL: bffAddress });
    cleanup.push(qa.close);
    const { api } = qa;
    const roles = [
      { name: "出货通知翻译", systemPrompt: "把输入 text 中的英文发货通知翻译成简体中文。保留 Orbit、数量和参考号，shipped items 译为已出货若干件商品。只输出翻译。" },
      { name: "出货数量复核", systemPrompt: "对照 original 原文与 translation 译文，校正数量和参考号。输出核对后的简体中文，保留 Orbit 和参考号，只输出最终文本。" },
    ];
    for (const role of roles) {
      const { agent } = await api<{ agent: { id: string } }>("/api/agents", { ...role, configuration: { modelId } });
      versions.push((await api<{ version: AgentVersion }>(`/api/agents/${agent.id}/versions`, {})).version);
    }
    const web = createStaticWebFixture();
    const webUrl = await listenHttp(web);
    cleanup.push(() => close(web));
    const proxy = createServer((req, res) => {
      const path = req.url ?? "/";
      const upstream = request(new URL(path, path.startsWith("/api/") ? qa.baseUrl : webUrl), { method: req.method, headers: req.headers }, response => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      });
      upstream.on("error", () => res.destroy());
      req.pipe(upstream);
    });
    const origin = await listenHttp(proxy);
    cleanup.push(() => close(proxy));
    const browser = await chromium.launch({ executablePath: process.env.ORBIT_BROWSER_EXECUTABLE });
    cleanup.push(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1320, height: 900 } });
    page.setDefaultTimeout(20_000);
    await page.goto(`${origin}/studio`);
    const message = page.locator(".orbit-chat-prompt textarea");
    const send = async (text: string) => {
      await message.fill(text);
      await page.getByRole("button", { name: "发送", exact: true }).click();
    };
    async function completed(ordinal: number, tool: string) {
      const sessionId = await vi.waitFor(async () => {
        const id = await page.evaluate(() => sessionStorage.getItem("orbit:workbench-session"));
        expect(id).toBeTruthy();
        return id!;
      });
      const view = await vi.waitFor(async () => {
        const next = await api<WorkbenchSessionView>(`/api/workbench/sessions/${sessionId}`);
        expect(next.turns.find(turn => turn.ordinal === ordinal)?.status).toMatch(/^(succeeded|failed|interrupted|cancelled)$/);
        return next;
      }, { interval: 600, timeout: 185_000 });
      const turn = view.turns.find(item => item.ordinal === ordinal)!;
      const operations = view.operations.filter(item => item.turnId === turn.id);
      const operation = operations.find(item => item.tool === tool && item.status === "succeeded");
      console.log("WORKBENCH_APPROVAL_TURN", JSON.stringify({ sessionId, ordinal, turnId: turn.id, status: turn.status, reply: turn.reply,
        error: turn.error, tasks: view.tasks.map(({ id, status, progress }) => ({ id, status, progress })),
        operations: operations.map(({ tool, status, arguments: args, error, result }) => ({ tool, status, args, error, design: result?.design })) }));
      if (ordinal === 1 && (turn.status !== "succeeded" || !operation?.result?.design)) {
        const task = view.tasks.find(task => task.kind === "workflow-design");
        if (task?.designSessionId) {
          const child = await api<AgentBuilderSession>(`/api/agent-builder/sessions/${task.designSessionId}`);
          console.log("WORKBENCH_APPROVAL_DESIGN_DIAGNOSTICS", JSON.stringify({
            turns: child.turns?.map(({ status, error }) => ({ status, error })),
            operations: child.operations.map(({ tool, status, detail }) => ({ tool, status, detail })),
          }));
        }
      }
      expect(turn.status).toBe("succeeded");
      expect(operation).toBeDefined();
      return { view, operation: operation! };
    }

    await send(`我想做一个出货复核 Workflow。每次上传一份英文通知，把原文传入唯一必填的字符串 text。复用已发布的「出货通知翻译」版本 ${versions[0]!.id}（输入 text）和「出货数量复核」版本 ${versions[1]!.id}（original 取原文，translation 取翻译角色的文本）。复核结束后进入本地人工审批，显示复核文本，审核人只需同意或拒绝。只有同意时才输出复核文本，最终只有字符串 text；拒绝不交付。请先交给 Workflow 设计助手保存方案，我要先在右栏看，不生成草稿，也不试跑。`);
    const { view: proposed, operation: proposal } = await completed(1, "design_workflow");
    expect(proposal.result?.design).toMatchObject({ canSaveDraft: true, openQuestions: [] });
    const task = proposed.tasks.find(task => task.kind === "workflow-design")!;
    expect(task?.designSessionId).toBeTruthy();
    expect(await api<WorkflowDraft[]>("/api/workflows")).toEqual([]);
    expect(proposed.resources.filter(resource => resource.type === "run")).toEqual([]);
    const readDesign = () => api<AgentBuilderSession>(`/api/agent-builder/sessions/${task.designSessionId}`);
    const design = await readDesign();
    if (useFixture) {
      expect(task.progress?.generation.calls).toBe(2);
      expect(design.operations.map(({ tool, status }) => [tool, status])).toEqual([
        ["update_workflow_design", "failed"], ["update_workflow_design", "succeeded"],
      ]);
    }
    const candidate = design.workflowDesign!;
    const { nodes, edges } = candidate.draft;
    expect(nodes.map(node => node.type).sort()).toEqual(["agent", "agent", "end", "human-approval", "start"]);
    const approval = nodes.find(node => node.type === "human-approval");
    const [translate, review] = versions.map(version => nodes.find(node => node.kind === "builtin" && node.type === "agent"
      && node.config.agentProfileId === `role:${candidate.roles.find(role => role.agentVersionId === version.id)?.id}`));
    expect(nodes.find(node => node.type === "start")).toMatchObject({ config: { inputs: [{ id: "text", dataType: "string", required: true }] } });
    expect(translate).toMatchObject({ config: { inputBindings: { text: { kind: "variable", ref: { scope: "workflow-input", inputId: "text" } } } } });
    expect(review).toMatchObject({ config: { inputBindings: {
      original: { kind: "variable", ref: { scope: "workflow-input", inputId: "text" } },
      translation: { kind: "variable", ref: { scope: "node-output", nodeId: translate?.id, portId: "result", path: ["text"] } },
    } } });
    const reviewedText = { scope: "node-output", nodeId: review?.id, portId: "result", path: ["text"] };
    expect(approval).toMatchObject({ config: { policyId: "local-manual", displayFields: [{ value: { kind: "variable", ref: reviewedText } }] } });
    expect(nodes.find(node => node.type === "end")).toMatchObject({ config: { outputs: [{ id: "text", dataType: "string", value: reviewedText }] } });
    expect(proposal.result?.design).toMatchObject({ outputs: [{ id: "text", dataType: "string", source: reviewedText, sourceNodeLabel: "出货数量复核" }] });
    expect(edges.filter(edge => edge.source.nodeId === approval?.id).map(edge => edge.source.portId)).toEqual(["approved"]);
    expect(candidate.roles.map(role => role.agentVersionId).sort()).toEqual(versions.map(version => version.id).sort());
    await page.getByRole("button", { name: "查看方案", exact: true }).last().click();
    const panel = page.getByRole("complementary", { name: "Workflow 设计方案" });
    await panel.getByLabel("流程名称", { exact: true }).waitFor();
    console.log("WORKBENCH_APPROVAL_REVIEWED", JSON.stringify({ taskId: task.id, designName: candidate.draft.name, childCalls: task.progress?.generation.calls }));
    await panel.getByLabel("流程名称", { exact: true }).fill("值班员确认出货");
    await panel.getByRole("button", { name: "保存方案修改" }).click();
    await vi.waitFor(async () => expect((await readDesign()).workflowDesign?.draft.name).toBe("值班员确认出货"));
    const submission = page.waitForRequest(request => request.method() === "POST" && /\/api\/workbench\/sessions\/[^/]+\/messages$/.test(request.url()));
    await panel.getByRole("button", { name: "生成可编辑 Workflow 草稿" }).click();
    const draftRequest = await submission;
    const { view: materialized, operation: saved } = await completed(2, "save_workflow_design");
    const manualTurn = materialized.turns.find(turn => turn.ordinal === 2)!;
    expect(manualTurn).toMatchObject({ saveWorkflowDraft: { taskId: task.id, revision: design.revision + 1 }, reply: expect.stringContaining("已生成可编辑 Workflow 草稿") });
    expect(manualTurn.progress).toBeUndefined();
    expect(materialized.operations.filter(operation => operation.turnId === manualTurn.id)).toEqual([saved]);
    expect(await api(new URL(draftRequest.url()).pathname, draftRequest.postDataJSON())).toMatchObject({ replayed: true, turn: { id: manualTurn.id } });
    const workflowId = saved.resources.find(resource => resource.type === "workflow")!.id;
    const draft = await api<WorkflowDraft>(`/api/workflows/${workflowId}`);
    expect(draft.name).toBe("值班员确认出货");
    expect(await api<WorkflowDraft[]>("/api/workflows")).toMatchObject([{ id: workflowId }]);
    expect(draft.nodes.find(node => node.id === approval!.id)).toMatchObject({ type: "human-approval" });
    const text = "Orbit shipped 37 items.\r\nReference: ORB-0037.\n";
    await page.locator('.orbit-chat-prompt input[type="file"][multiple]:enabled').setInputFiles({ name: "shipping-note.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
    await page.getByText("shipping-note.txt", { exact: true }).waitFor();
    if (fixture) page.on("request", request => {
      if (request.method() === "POST" && /\/api\/workbench\/sessions\/[^/]+\/messages$/.test(request.url())) {
        [uploadedFileId] = request.postDataJSON()?.fileIds ?? [];
      }
    });
    await send(`请试跑刚保存的 Workflow ${workflowId}，用 shipping-note.txt 附件原文作为 text。只启动一次，到人工审批就等我。`);
    const { view: launched, operation } = await completed(3, "run_workflow");
    if (fixture) {
      const runRequests = fixture.requests.filter(({ body }) => body.tools?.some((tool: { function: { name: string } }) => tool.function.name === "run_workflow"));
      expect(runRequests.length).toBeGreaterThan(0);
      for (const { body } of runRequests) {
        const names = body.tools.map((tool: { function: { name: string } }) => tool.function.name);
        expect(names).not.toContain("get_workflow_attachment");
        expect(names).not.toContain("import_workflow_attachment");
      }
    }
    const runId = operation.resources.find(resource => resource.type === "run")!.id;
    expect(launched.resources.filter(resource => resource.type === "run")).toHaveLength(1);
    const activity = page.getByRole("region", { name: "第 3 轮操作与结果" });
    await activity.getByRole("button", { name: "查看结果", exact: true }).click();
    const result = page.getByRole("dialog", { name: "运行详情" });
    const interrupt = result.getByRole("complementary", { name: "当前运行等待人工决定" });
    const approve = interrupt.getByRole("button", { name: "同意并继续" });
    await approve.waitFor({ timeout: 90_000 });
    await interrupt.getByText(/ORB-0037/).waitFor();
    const runPath = `/api/workflow-runs/${runId}`;
    const waiting = await api<WorkflowRunSnapshot>(runPath);
    expect(waiting).toMatchObject({ id: runId, status: "waiting", inputs: { text }, waiting: { nodeId: approval!.id } });
    const file = launched.turns.find(turn => turn.ordinal === 3)?.files?.find(file => file.name === "shipping-note.txt");
    expect(file?.id).toEqual(expect.any(String));
    expect(operation.arguments).toMatchObject({ workflowId, revision: draft.revision, inputFiles: [{ fileId: file!.id, inputKey: "text" }] });
    expect(waiting.output).toBeUndefined();
    expect(Object.values(waiting.childRuns ?? {}).map(child => child.agentVersion?.id)).toEqual(versions.map(version => version.id));
    const rejecting = decision === "拒绝";
    if (rejecting) {
      await qa.restartAgent();
      await page.reload();
      await activity.getByRole("button", { name: "查看结果", exact: true }).click();
      await interrupt.getByText(waiting.waiting!.waiting!.interruptId, { exact: true }).waitFor();
      expect(await api<WorkflowRunSnapshot>(runPath)).toMatchObject({ id: runId, nativeRunId: waiting.nativeRunId,
        status: "waiting", childRuns: waiting.childRuns, waiting: waiting.waiting });
    }
    const resumeRequest = page.waitForRequest(request => request.method() === "POST" && new URL(request.url()).pathname === `${runPath}/resume`);
    await interrupt.getByRole("button", { name: `${decision}并继续` }).click();
    const submitted = (await resumeRequest).postDataJSON();
    expect(submitted).toMatchObject({ interruptId: waiting.waiting!.waiting!.interruptId, action: rejecting ? "reject" : "approve", idempotencyKey: expect.any(String) });
    const finished = await vi.waitFor(async () => {
      const run = await api<WorkflowRunSnapshot>(runPath);
      expect(isTerminalWorkflowRunStatus(run.status)).toBe(true);
      return run;
    }, { timeout: 15_000 });
    expect(finished, JSON.stringify({ error: finished.error, approval: finished.nodeRuns[approval!.id], end: finished.nodeRuns.end })).toMatchObject({
      id: runId, status: "succeeded", nativeRunId: waiting.nativeRunId, childRuns: waiting.childRuns,
    });
    await interrupt.waitFor({ state: "hidden" });
    if (rejecting) {
      expect(finished.output).toBeUndefined();
      expect(finished.nodeRuns[approval!.id]).toMatchObject({ output: { rejected: { action: "reject", interruptId: submitted.interruptId } } });
      expect(finished.nodeRuns.end).toMatchObject({ status: "skipped", attempt: 0 });
      expect(await api<WorkflowRunSnapshot>(`${runPath}/resume`, submitted)).toMatchObject({ id: runId, nodeRuns: finished.nodeRuns, childRuns: waiting.childRuns });
      const session = await api<WorkbenchSessionView>(`/api/workbench/sessions/${launched.id}`);
      expect(session.resources.filter(resource => resource.type === "run").map(resource => resource.id)).toEqual([runId]);
      await result.getByText("尚无输出结果。", { exact: true }).waitFor();
      await result.getByRole("region", { name: "执行时间线" }).getByText("已拒绝", { exact: true }).waitFor();
    } else {
      expect(finished.output).toEqual({ text: expect.stringMatching(/Orbit[\s\S]*37[\s\S]*ORB-0037/) });
      await result.getByText(String(finished.output?.text), { exact: true }).waitFor();
    }
    console.log("WORKBENCH_APPROVAL_FINISHED", JSON.stringify({ workflowId, runId, approval: approval!.id, decision, output: finished.output }));
    if (!rejecting) return;

    // 审批响应及幂等复查完成后，记录稳定的原运行快照用于复跑前后对照。
    const sourceBeforeReplay = await api<WorkflowRunSnapshot>(runPath);
    rejectedRunId = runId;
    await result.getByRole("button", { name: "关闭结果", exact: true }).first().click();
    const draftPath = `/api/workflows/${workflowId}`;
    const latest = await api<WorkflowDraft>(draftPath, { expectedRevision: draft.revision, draft: { ...draft, name: "待再次复核的出货通知" } }, "PUT");
    expect(latest.revision).toBe(draft.revision + 1);
    const replayRequest = page.waitForRequest(request => request.method() === "POST" && /\/api\/workbench\/sessions\/[^/]+\/messages$/.test(new URL(request.url()).pathname));
    const replayByChat = process.env.ORBIT_WORKBENCH_REPLAY_CHAT === "1";
    if (replayByChat) {
      await send("刚拒绝的那次出货复核，用它当时保存的完整输入，按这个 Workflow 的最新草稿再跑一次。我这次没有上传新文件，走到人工审批就等我。");
    } else {
      await message.fill("尚未发送的备注");
      await activity.getByRole("button", { name: "查看结果", exact: true }).click();
      await result.getByRole("button", { name: "按原输入复跑", exact: true }).click();
    }
    const replaySubmission = await replayRequest;
    const { view: replayed, operation: replay } = await completed(4, "run_workflow");
    expect(replayed.turns.at(-1)?.files ?? []).toEqual([]);
    if (replayByChat) {
      expect(replaySubmission.postDataJSON()).not.toHaveProperty("replayWorkflowRun");
      expect(replayed.turns.at(-1)?.reply).toContain("已按原输入发起新的运行");
    } else {
      expect(replaySubmission.postDataJSON()).toMatchObject({ replayWorkflowRun: runId });
      expect(replayed.turns.at(-1)).toMatchObject({ replayWorkflowRun: runId, reply: expect.stringContaining("已按原输入发起新的运行") });
      expect(replayed.turns.at(-1)?.progress).toBeUndefined();
      expect(await message.inputValue()).toBe("尚未发送的备注");
    }
    const replayId = replay.resources.find(resource => resource.type === "run")!.id;
    expect(replayId).not.toBe(runId);
    expect(replay.arguments).toEqual({ sourceRunId: runId });
    expect(replay.result).toMatchObject({ runId: replayId, sourceRunId: runId, revision: latest.revision });
    expect(await api(new URL(replaySubmission.url()).pathname, replaySubmission.postDataJSON())).toMatchObject({ replayed: true });
    const replayPath = `/api/workflow-runs/${replayId}`;
    const replayDefinition = await api<WorkflowDraft>(`${replayPath}/definition`);
    expect(replayDefinition).toMatchObject({ name: latest.name, revision: latest.revision });
    await page.getByRole("region", { name: "第 4 轮操作与结果" }).getByRole("button", { name: "查看结果", exact: true }).click();
    await approve.waitFor({ timeout: 90_000 });
    await interrupt.getByText(/ORB-0037/).waitFor();
    const replayWaiting = await api<WorkflowRunSnapshot>(replayPath);
    expect(replayWaiting).toMatchObject({ id: replayId, status: "waiting", inputs: finished.inputs });
    expect(replayWaiting.waiting?.waiting?.interruptId).not.toBe(submitted.interruptId);
    expect(replayWaiting.nativeRunId).not.toBe(finished.nativeRunId);
    expect(Object.values(replayWaiting.childRuns ?? {}).map(child => child.agentVersion?.id)).toEqual(versions.map(version => version.id));
    expect(replayWaiting.output).toBeUndefined();
    await approve.click();
    await vi.waitFor(async () => expect(await api<WorkflowRunSnapshot>(replayPath)).toMatchObject({ id: replayId, status: "succeeded", output: { text: expect.stringMatching(/Orbit[\s\S]*37[\s\S]*ORB-0037/) } }));
    expect(await api<WorkflowRunSnapshot>(runPath)).toEqual(sourceBeforeReplay);
    const runs = (await api<WorkbenchSessionView>(`/api/workbench/sessions/${launched.id}`)).resources.filter(resource => resource.type === "run");
    expect(runs.map(resource => resource.id)).toEqual([runId, replayId]);
    console.log("WORKBENCH_REPLAY_FINISHED", JSON.stringify({ workflowId, sourceRunId: runId, runId: replayId, revision: latest.revision }));
  } finally { await cleanupFixture(cleanup); }
}, 600_000);
