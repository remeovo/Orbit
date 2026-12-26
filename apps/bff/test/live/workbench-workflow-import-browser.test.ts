import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { createServer as createSocket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinNodeRegistry, type BuiltinWorkflowNode, type WorkflowDraft, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { createBuilderLiveHttp } from "../../../agent-cli/test/fixtures/builder-live-http.js";
import { startModelProvider } from "../../../agent-cli/test/fixtures/model-provider.js";
import { createStaticWebFixture } from "../helpers/static-web-fixture.mjs";
import { cleanupFixture, listenHttp } from "../helpers/workflow-http-fixture.js";
import { createTestDraft } from "../unit/workflows/test-fixtures.js";

const close = (server: Server) => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
const versionMissing = "Agent 节点引用的发布版本不存在或不可用。";
const expectedSummary = "人工核对出货清单后归档。";

it.skipIf(!process.env.ORBIT_BROWSER_EXECUTABLE && process.env.ORBIT_WORKBENCH_IMPORT_BROWSER !== "1")("通过主对话预览附件、确认导入并从侧栏和 Agent 修改同一草稿", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-workbench-import-browser-"));
  const cleanup: Array<() => Promise<unknown>> = [() => rm(root, { recursive: true, force: true })];
  try {
    const connectionStore = join(root, "connections");
    const source = process.env.ORBIT_WORKBENCH_IMPORT_CONNECTION_ROOT;
    let approvalFileId: string | undefined;
    const environment: NodeJS.ProcessEnv = { MODEL_CODING: "" };
    if (source) await cp(source, connectionStore, { recursive: true });
    else {
      await mkdir(connectionStore);
      const provider = await startModelProvider({
        repeatTool: true,
        selectTool: body => {
          const messages: Array<{ role: string; content: string }> = body.messages;
          const lastUser = messages.findLastIndex(item => item.role === "user");
          const goal = messages[lastUser]?.content ?? "";
          const replies = messages.slice(lastUser + 1).filter(item => item.role === "tool");
          const [id, sourceRunId] = goal.match(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/g) ?? [];
          if (!id) return;
          if (goal.includes("确认导入") && !replies.length) return { name: "import_workflow_attachment", input: { attachmentId: id } };
          if (goal.includes("发布诊断") && !replies.length) return { name: "get_workflow_attachment", input: { attachmentId: id } };
          if (goal.includes("运行审批演练") || goal.includes("复跑审批演练")) {
            if (!replies.length) return sourceRunId ? { name: "rerun_workflow", input: { sourceRunId } } : { name: "get_workflow", input: { workflowId: id } };
            if (replies.length === 1) return { name: "run_workflow", input: { workflowId: id, revision: 4, inputFiles: [{ fileId: approvalFileId, inputKey: "text" }] } };
            return;
          }
          if (!goal.includes("人工核对出货清单后归档")) return;
          if (!replies.length) return { name: "get_workflow", input: { workflowId: id } };
          if (replies.length === 1) return { name: "update_workflow_draft", input: { workflowId: id, revision: 1, patch: { summary: expectedSummary } } };
        },
        text: body => body.messages.some((item: { role: string; content?: string }) => item.role === "system" && item.content?.includes("你只归纳历史设计资料"))
          ? JSON.stringify({ summary: "在同一份出货流程草稿上验收附件输入和侧栏审批。", confirmedConstraintIds: [], openQuestionIds: [] })
          : "已处理，请核对右侧内容。",
      });
      cleanup.push(() => provider.close());
      const config = join(root, "model.json");
      await writeFile(config, JSON.stringify({ providers: { qa: { provider: "openai-compatible", baseUrl: provider.baseUrl } }, models: { qa: { provider: "qa", modelId: "test", supportsTools: true } } }));
      environment.MODEL_CONFIG_FILE = config;
    }
    const socket = createSocket();
    await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
    const address = socket.address();
    await new Promise<void>(resolve => socket.close(() => resolve()));
    if (!address || typeof address === "string") throw new Error("Missing local test port");
    const qa = await createBuilderLiveHttp(connectionStore, address.port, { ...environment, ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${address.port}` });
    cleanup.push(qa.close);
    const web = createStaticWebFixture();
    cleanup.push(() => close(web));
    const webUrl = await listenHttp(web);
    const proxy = createServer((req, res) => {
      const path = req.url ?? "/";
      const upstream = request(new URL(path, path.startsWith("/api/") ? qa.baseUrl : webUrl), { method: req.method, headers: req.headers }, response => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      });
      upstream.on("error", () => res.destroy());
      req.pipe(upstream);
    });
    cleanup.push(() => close(proxy));
    const origin = await listenHttp(proxy);
    const browser = await chromium.launch({ executablePath: process.env.ORBIT_BROWSER_EXECUTABLE });
    cleanup.push(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1320, height: 900 } });
    page.setDefaultTimeout(12_000);
    await page.goto(`${origin}/studio`);
    // 使用真实浏览器的选择、预览、聊天和编辑入口，只有固定测试数据来自 API。
    const fileInput = page.getByLabel("选择 JSON 附件", { exact: true });
    await fileInput.waitFor({ state: "attached" });
    await page.getByText("请先配置可用模型", { exact: false }).waitFor({ state: "hidden" });
    const attach = (name: string, text: string) => fileInput.setInputFiles({ name, mimeType: "application/json", buffer: Buffer.from(text) });
    const preview = page.getByRole("complementary", { name: "Workflow 导入预览" });
    const panel = page.getByRole("complementary", { name: "Workflow 草稿", exact: true });
    const message = page.locator(".orbit-chat-prompt textarea");
    const send = () => page.getByRole("button", { name: "发送", exact: true }).click();
    const flows = () => qa.api<WorkflowDraft[]>("/api/workflows");
    async function completed(tool: string, previousTurns: number) {
      const id = await page.evaluate(() => sessionStorage.getItem("orbit:workbench-session"));
      expect(id).toBeTruthy();
      const view = await vi.waitFor(async () => {
        const next = await qa.api<WorkbenchSessionView>(`/api/workbench/sessions/${id}`);
        expect(next.turns.length).toBeGreaterThan(previousTurns);
        expect(next.turns.at(-1)?.status).not.toBe("running");
        return next;
      }, { interval: 300, timeout: 60_000 });
      const turn = view.turns.at(-1)!;
      expect(turn.status, JSON.stringify(turn.error)).toBe("succeeded");
      expect(view.operations.find(op => op.tool === tool && op.turnId === turn.id)).toMatchObject({ status: "succeeded" });
      return view;
    }

    await attach("broken.json", "{broken");
    await page.getByRole("alert").filter({ hasText: "文件不是有效 JSON。" }).waitFor();
    expect(await flows()).toEqual([]);
    const uploaded = { ...createTestDraft("source-import"), name: "出货复核导入" };
    await attach("shipping-review.json", JSON.stringify(uploaded));
    await preview.getByText("2 个节点 · 1 条连线", { exact: true }).waitFor();
    await preview.getByText("开始 (out) → 结束 (in)", { exact: true }).waitFor();
    await preview.getByText("发布前校验通过", { exact: true }).waitFor();
    expect(await flows()).toEqual([]);
    await send();
    await completed("get_workflow_attachment", 0);
    expect(await flows()).toEqual([]);
    await page.reload();
    await page.getByRole("button", { name: "预览 Workflow · shipping-review.json", exact: true }).click();
    await preview.getByRole("button", { name: "确认导入草稿", exact: true }).click();
    const imported = await completed("import_workflow_attachment", 1);
    const [draft] = await flows();
    expect(draft).toMatchObject({ name: uploaded.name, revision: 0 });
    expect(draft!.id).not.toBe(uploaded.id);
    const id = draft!.id;
    expect(imported.resources).toEqual([{ type: "workflow", id, revision: 0 }]);
    await preview.getByRole("button", { name: "编辑已导入草稿", exact: true }).click();
    const draftName = panel.getByLabel("流程名称", { exact: true });
    await draftName.fill("出货复核 · 人工微调");
    await panel.getByRole("button", { name: "保存草稿修改", exact: true }).click();
    await panel.getByText("修订 1", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "让 Agent 调整", exact: true }).click();
    expect(await message.inputValue()).toContain(id);
    await message.fill(`请先读取 Workflow 草稿 ${id} 的最新修订，再把流程说明改为「${expectedSummary}」；其他字段不变。`);
    await send();
    await completed("update_workflow_draft", 2);
    await panel.getByText("修订 2", { exact: true }).waitFor();
    expect((await flows()).map(({ id, name, summary, revision }) => ({ id, name, summary, revision }))).toEqual([
      { id, name: "出货复核 · 人工微调", summary: expectedSummary, revision: 2 },
    ]);
    await panel.getByRole("button", { name: "打开画布", exact: true }).click();
    await page.locator(".react-flow__edge-path").waitFor({ state: "attached" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    const reopenPreview = page.getByRole("button", { name: "预览 Workflow · shipping-review.json", exact: true });
    await reopenPreview.click();
    await preview.getByRole("button", { name: "编辑已导入草稿", exact: true }).click();
    await panel.getByText("修订 2", { exact: true }).waitFor();
    expect(await draftName.inputValue()).toBe("出货复核 · 人工微调");
    const chatBounds = await page.locator(".workbench-chat").boundingBox();
    const panelBounds = await panel.boundingBox();
    expect(chatBounds).not.toBeNull();
    expect(panelBounds).not.toBeNull();
    expect(panelBounds!.x).toBeGreaterThanOrEqual(chatBounds!.x + chatBounds!.width - 1);
    expect(panelBounds!.x + panelBounds!.width).toBeLessThanOrEqual(391);
    await draftName.fill("出货复核 · 窄屏校对");
    await panel.getByRole("button", { name: "保存草稿修改", exact: true }).click();
    await panel.getByText("修订 3", { exact: true }).waitFor();
    expect(await flows()).toMatchObject([{ id, name: "出货复核 · 窄屏校对", revision: 3 }]);
    await page.setViewportSize({ width: 1320, height: 900 });

    const definition = builtinNodeRegistry.get("agent")!;
    const config = { ...definition.createDefaultConfig(), agentProfileId: "removed-profile", agentVersionId: "removed-version" };
    const unavailable: WorkflowDraft = { ...uploaded, name: "缺失版本的出货复核", nodes: [uploaded.nodes[0]!, {
      kind: "builtin", id: "review", type: "agent", version: definition.version, label: "复核 Agent", position: { x: 0, y: 80 }, config, ports: definition.createPorts(config),
    }, uploaded.nodes[1]!], edges: [
      { id: "start-review", source: { nodeId: "start", portId: "out" }, target: { nodeId: "review", portId: "in" } },
      { id: "review-end", source: { nodeId: "review", portId: "result" }, target: { nodeId: "end", portId: "in" } },
    ] };
    await attach("missing-version.json", JSON.stringify(unavailable));
    await preview.getByText(versionMissing, { exact: false }).waitFor();
    await preview.getByRole("button", { name: "导入待修复草稿", exact: true }).click();
    const pending = await completed("import_workflow_attachment", 3);
    expect(pending.operations.filter(op => op.tool === "import_workflow_attachment").at(-1)?.result).toMatchObject({ publishable: false });
    const drafts = await flows();
    expect(drafts).toHaveLength(2);
    const current = drafts.find(item => item.id === id)!;
    const approval = builtinNodeRegistry.get("human-approval")!;
    const approvalConfig: BuiltinWorkflowNode<"human-approval">["config"] = {
      ...approval.createDefaultConfig(),
      displayFields: [{ id: "details", label: "待确认冲突", value: { kind: "variable", ref: { scope: "node-output", nodeId: "details", portId: "result" } } }],
      decisionSchema: { type: "object", required: ["resolvedClauses"], properties: { resolvedClauses: { type: "object", title: "确认后的条款" } } },
    };
    const condition = builtinNodeRegistry.get("condition")!;
    const conditionConfig = { ...condition.createDefaultConfig(), expression: "true" };
    const code = builtinNodeRegistry.get("code")!;
    const details: BuiltinWorkflowNode<"code">["config"] = {
      language: "javascript", source: 'return { ruleId: "WH-08", conflict: "queue", text: input.text };',
      inputs: { text: { kind: "variable", ref: { scope: "workflow-input", inputId: "text" } } },
    };
    const start = current.nodes[0];
    if (start?.kind !== "builtin" || start.type !== "start") throw new Error("Expected start node");
    const startConfig = { inputs: [{ id: "text", name: "审批原文", dataType: "string" as const, required: true }] };
    const withApproval: WorkflowDraft = { ...current, nodes: [{ ...start, config: startConfig, ports: builtinNodeRegistry.get("start")!.createPorts(startConfig) }, {
      kind: "builtin", id: "condition", type: "condition", version: condition.version, label: "是否有冲突",
      position: { x: 0, y: 80 }, config: conditionConfig, ports: condition.createPorts(conditionConfig),
    }, {
      kind: "builtin", id: "details", type: "code", version: code.version, label: "冲突详情",
      position: { x: 0, y: 160 }, config: details, ports: code.createPorts(details),
    }, {
      kind: "builtin", id: "approval", type: "human-approval", version: approval.version, label: "出货人工复核",
      position: { x: 0, y: 240 }, config: approvalConfig, ports: approval.createPorts(approvalConfig),
    }, current.nodes[1]!], edges: [
      { id: "start-condition", source: { nodeId: "start", portId: "out" }, target: { nodeId: "condition", portId: "in" } },
      { id: "condition-details", source: { nodeId: "condition", portId: "true" }, target: { nodeId: "details", portId: "in" } },
      { id: "condition-end", source: { nodeId: "condition", portId: "false" }, target: { nodeId: "end", portId: "in" } },
      { id: "details-approval", source: { nodeId: "details", portId: "result" }, target: { nodeId: "approval", portId: "in" } },
      { id: "approval-end", source: { nodeId: "approval", portId: "approved" }, target: { nodeId: "end", portId: "in" } },
    ] };
    await qa.api(`/api/workflows/${id}`, { expectedRevision: current.revision, draft: withApproval }, "PUT");
    const approvalText = "Orbit shipped 37 items.\r\nReference: ORB-0037.\n";
    await page.locator('.orbit-chat-prompt input[type="file"][multiple]:enabled').setInputFiles({
      name: "approval-note.txt", mimeType: "text/plain", buffer: Buffer.from(approvalText),
    });
    await page.getByText("approval-note.txt", { exact: true }).waitFor();
    await message.fill(`请运行审批演练。读取工作流 ${id} 最新修订，把 approval-note.txt 附件全文直接传给 text 字段，启动一次，到人工复核就停下来等我。`);
    await page.route("**/api/workbench/sessions/*/messages", async route => {
      const payload = route.request().postDataJSON();
      if (payload?.message?.includes("请运行审批演练")) [approvalFileId] = payload.fileIds ?? [];
      await route.continue();
    });
    await send();
    const started = await completed("run_workflow", 4);
    const runId = started.operations.find(op => op.tool === "run_workflow" && op.turnId === started.turns.at(-1)?.id)!.resources.find(resource => resource.type === "run")!.id;
    await page.getByRole("button", { name: "查看结果", exact: true }).click();
    const result = page.getByRole("dialog", { name: "运行详情", exact: true });
    const approve = result.getByRole("button", { name: "同意并继续", exact: true });
    await approve.waitFor();
    const interrupt = result.getByRole("complementary", { name: "当前运行等待人工决定" });
    await interrupt.getByText(/"ruleId": "WH-08"/).waitFor();
    const confirmedClauses = { "WH-08": "渠道 queue 须拒绝。" };
    const confirmedInput = interrupt.getByPlaceholder("object JSON");
    const runPath = `/api/workflow-runs/${runId}`;
    const runUrl = origin + runPath;
    const before = await qa.api<WorkflowRunSnapshot>(runPath);
    expect(before).toMatchObject({ id: runId, status: "waiting", inputs: { text: approvalText }, waiting: { nodeId: "approval" } });
    await page.route(runUrl, route => route.fulfill({ status: 503, json: { ok: false, error: { code: "WORKFLOW_RUNTIME_DRAINING" } } }));
    await result.getByRole("button", { name: "重试", exact: true }).waitFor();
    expect(await approve.isDisabled()).toBe(true);
    await page.unroute(runUrl);
    // 保持抽屉开启，不手工刷新也不重新发起 Workflow。
    await result.getByRole("button", { name: "重试", exact: true }).waitFor({ state: "hidden" });
    await confirmedInput.fill(JSON.stringify(confirmedClauses));
    await approve.click();
    await vi.waitFor(async () => {
      const finished = await qa.api<WorkflowRunSnapshot>(runPath);
      expect(finished).toMatchObject({ id: runId, status: "succeeded", nodeRuns: { start: before.nodeRuns.start,
        details: { status: "succeeded", attempt: 1 }, approval: { output: { approved: { data: { resolvedClauses: confirmedClauses } } } },
        end: { status: "succeeded", attempt: 1 },
      } });
    });
    await result.getByRole("button", { name: "关闭结果", exact: true }).click();
    await page.reload();
    await message.fill(`请复跑审批演练。读取工作流 ${id} 最新修订，沿用运行 ${runId} 的完整输入，到人工复核就停下来等我。`);
    await send();
    const rerun = await completed("run_workflow", 5);
    const rerunOperation = rerun.operations.find(op => op.tool === "run_workflow" && op.turnId === rerun.turns.at(-1)?.id)!;
    expect(rerunOperation.result).toMatchObject({ sourceRunId: runId, revision: 4 });
    const rerunId = rerunOperation.resources.find(resource => resource.type === "run")!.id;
    expect(rerunId).not.toBe(runId);
    const rerunActivity = page.getByRole("region", { name: `第 ${rerun.turns.at(-1)!.ordinal} 轮操作与结果` });
    await rerunActivity.getByRole("button", { name: "查看结果", exact: true }).click();
    await approve.waitFor();
    await vi.waitFor(async () => {
      expect(await qa.api<WorkflowRunSnapshot>(`/api/workflow-runs/${rerunId}`)).toMatchObject({ status: "waiting", inputs: before.inputs, waiting: { nodeId: "approval" } });
    });
    await confirmedInput.fill(JSON.stringify(confirmedClauses));
    await approve.click();
    await vi.waitFor(async () => expect((await qa.api<WorkflowRunSnapshot>(`/api/workflow-runs/${rerunId}`)).status).toBe("succeeded"));
  } finally { await cleanupFixture(cleanup); }
}, 300_000);
