import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { createServer as createSocket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinNodeRegistry, type WorkflowDraft } from "@orbit/workflow-core";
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
          const id = goal.match(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/)?.[0];
          if (!id) return;
          if (goal.includes("确认导入") && !replies.length) return { name: "import_workflow_attachment", input: { attachmentId: id } };
          if (goal.includes("发布诊断") && !replies.length) return { name: "get_workflow_attachment", input: { attachmentId: id } };
          if (!goal.includes("人工核对出货清单后归档")) return;
          if (!replies.length) return { name: "get_workflow", input: { workflowId: id } };
          if (replies.length === 1) return { name: "update_workflow_draft", input: { workflowId: id, revision: 1, patch: { summary: expectedSummary } } };
        },
        text: () => "已处理，请核对右侧内容。",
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
      return vi.waitFor(async () => {
        const view = await qa.api<WorkbenchSessionView>(`/api/workbench/sessions/${id}`);
        expect(view.turns.length).toBeGreaterThan(previousTurns);
        const turn = view.turns.at(-1)!;
        expect(turn.status, JSON.stringify(turn.error)).toBe("succeeded");
        expect(view.operations.find(op => op.tool === tool && op.turnId === turn.id)).toMatchObject({ status: "succeeded" });
        return view;
      }, { interval: 300, timeout: 60_000 });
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
    expect(await flows()).toHaveLength(2);
  } finally { await cleanupFixture(cleanup); }
}, 300_000);
