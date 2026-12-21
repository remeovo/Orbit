import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { AgentSpace, AgentSpaceDetail, AgentSpaceFile, WorkbenchSessionView } from "@orbit/runtime-contracts";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";
import { startModelProvider } from "../fixtures/model-provider.js";

const image = process.env.ORBIT_AGENT_SPACE_TEST_IMAGE_ID;

it.skipIf(!image)("从主会话用固定 Agent 运行 CSV、复用报表、审批删除并隔离工作区", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-workspace-csv-"));
  const provider = await startModelProvider({ text: body => {
    const prompt = JSON.stringify(body.messages);
    if (prompt.includes("申请删除")) return JSON.stringify({ operation: "delete", index: 0 });
    if (prompt.includes("计算环比")) return JSON.stringify({ operation: "compare", group: "region", measure: "sales", previousGroup: "group", previousMeasure: "total" });
    return JSON.stringify({ operation: "sum", group: "region", measure: "sales" });
  } });
  let qa: Awaited<ReturnType<typeof createBuilderLiveHttp>> | undefined;
  try {
    const config = join(root, "models.json");
    await writeFile(config, JSON.stringify({ providers: { qa: { provider: "openai-compatible", baseUrl: provider.baseUrl } }, models: { "qa-csv": { provider: "qa", modelId: "test" } } }));
    qa = await createBuilderLiveHttp(root, 0, { MODEL_CONFIG_FILE: config, MODEL_CODING: "", ORBIT_AGENT_SPACE_IMAGE_ID: image, ORBIT_AGENT_SPACE_OCI_RUNTIME: process.env.ORBIT_AGENT_SPACE_OCI_RUNTIME ?? "runc" });
    const { api, baseUrl } = qa;
    const sales = await api<AgentSpace>("/api/local-agent-spaces", { name: "销售运营" });
    const other = await api<AgentSpace>("/api/local-agent-spaces", { name: "其他空间" });
    const rootPath = `/api/agent-spaces/${sales.id}`;
    const profile = await api<{ agent: { id: string } }>("/api/agents", { name: "销售报表", systemPrompt: "计算销售汇总和环比", configuration: { modelId: "qa-csv" } });
    const { version } = await api<{ version: { id: string } }>(`/api/agents/${profile.agent.id}/versions`, {});
    const detail = () => api<AgentSpaceDetail>(rootPath);
    const upload = (name: string, csv: string, path = rootPath) => api<AgentSpaceFile>(`${path}/files`, { name, csv });
    const workspaceSession = () => api<WorkbenchSessionView>("/api/workbench/sessions", { modelId: "qa-csv", workspaceId: sales.id });
    const sessionView = (id: string) => api<WorkbenchSessionView>(`/api/workbench/sessions/${id}`);
    const done = (id: string) => vi.waitFor(async () => {
      const view = await sessionView(id);
      expect(view.turns.at(-1)?.status).toMatch(/^(succeeded|failed|cancelled)$/);
      return view;
    }, { timeout: 15_000, interval: 50 });
    async function submit(session: WorkbenchSessionView, message: string, inputIds: string[]) {
      const input = { revision: session.revision, turnId: randomUUID(), message, spaceRun: { versionId: version.id, inputIds } };
      await api(`/api/workbench/sessions/${session.id}/messages`, input);
      const view = await done(session.id);
      expect(await api(`/api/workbench/sessions/${session.id}/messages`, input)).toMatchObject({ replayed: true });
      return view;
    }
    let first: WorkbenchSessionView;
    let second: WorkbenchSessionView;
    let current: AgentSpaceFile;
    if (process.env.ORBIT_BROWSER_EXECUTABLE) {
      // @ts-expect-error BFF 的测试依赖提供 Chrome 驱动和静态 Web fixture。
      const { chromium } = await import("../../../bff/node_modules/playwright/index.mjs");
      // @ts-expect-error 静态测试服务器是原生 JS fixture。
      const { createStaticWebFixture } = await import("../../../bff/test/helpers/static-web-fixture.mjs");
      async function listen(server: ReturnType<typeof createServer>) {
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Chrome fixture has no address");
        return `http://127.0.0.1:${address.port}`;
      }
      const web = createStaticWebFixture();
      const webUrl = await listen(web);
      const gateway = createServer((req, res) => {
        const path = req.url ?? "/";
        const upstream = request(new URL(path, path.startsWith("/api/") ? baseUrl : webUrl), { method: req.method, headers: req.headers }, response => {
          res.writeHead(response.statusCode ?? 502, response.headers); response.pipe(res);
        });
        upstream.on("error", () => res.destroy());
        req.pipe(upstream);
      });
      const browser = await chromium.launch({ executablePath: process.env.ORBIT_BROWSER_EXECUTABLE });
      try {
        const origin = await listen(gateway);
        const page = await browser.newPage({ viewport: { width: 1160, height: 850 } });
        await page.goto(origin + "/studio");
        await page.getByRole("button", { name: "在 销售运营 新聊天" }).click();
        expect(await page.getByRole("button", { name: "主助手模型" }).count()).toBe(0);
        const panel = page.getByRole("complementary", { name: "销售运营", exact: true });
        const input = page.getByRole("textbox", { name: "消息", exact: true });
        const run = page.getByRole("button", { name: "运行任务", exact: true });
        await panel.getByRole("heading", { name: "销售运营" }).waitFor();
        const divider = panel.getByRole("separator", { name: "调整 Agent 空间宽度" });
        const bounds = (await divider.boundingBox())!;
        const start = (await panel.boundingBox())!.width;
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        await page.mouse.down();
        await page.mouse.move(bounds.x + bounds.width / 2 - 72, bounds.y + bounds.height / 2, { steps: 8 });
        await page.mouse.up();
        await vi.waitFor(async () => expect((await panel.boundingBox())!.width).toBeGreaterThan(start + 60));
        const widened = (await panel.boundingBox())!.width;
        await divider.press("ArrowRight");
        await vi.waitFor(async () => expect((await panel.boundingBox())!.width).toBeCloseTo(widened - 16, 0));
        await page.reload();
        await page.getByRole("button", { name: "在 销售运营 新聊天" }).click();
        await vi.waitFor(async () => expect((await panel.boundingBox())!.width).toBeCloseTo(widened - 16, 0));
        const uploadButton = panel.getByRole("button", { name: /拖放或选择文件/ });
        const send = page.getByRole("button", { name: "发送", exact: true });
        const collapse = page.getByRole("button", { name: "收起 Agent 空间", exact: true });
        const expand = page.getByRole("button", { name: "展开 Agent 空间", exact: true });
        for (const width of [540, 390, 320]) {
          await page.setViewportSize({ width, height: 480 });
          const railBox = (await panel.boundingBox())!;
          const inputBox = (await input.boundingBox())!;
          expect(railBox.x, `${width}px 下聊天区应在 Agent 空间左侧`).toBeGreaterThanOrEqual(inputBox.x + inputBox.width);
          expect(railBox.x + railBox.width).toBeLessThanOrEqual(width);
          expect(await divider.isVisible()).toBe(true);
          // 可见性检查会通过被滚动区域裁切的按钮，需要比较边界。
          const uploadFits = await uploadButton.evaluate((button: HTMLElement) => {
            const scroller = button.closest(".orbit-agent-space-scroll")!.getBoundingClientRect();
            const box = button.getBoundingClientRect();
            return box.top >= scroller.top && box.bottom <= Math.min(scroller.bottom, window.innerHeight);
          });
          expect(uploadFits, `上传区应完整显示在 ${width} × 480 的首屏内`).toBe(true);
          const sendBox = (await send.boundingBox())!;
          expect(sendBox.y + sendBox.height).toBeLessThanOrEqual(480);
          expect(await collapse.getAttribute("aria-expanded")).toBe("true");
          await collapse.click();
          expect(await panel.isVisible()).toBe(false);
          expect((await input.boundingBox())!.width).toBeGreaterThan(inputBox.width);
          expect(await expand.getAttribute("aria-expanded")).toBe("false");
          await expand.click();
          expect((await panel.boundingBox())!.width).toBe(railBox.width);
        }
        const [fileChooser] = await Promise.all([page.waitForEvent("filechooser"), uploadButton.click()]);
        await fileChooser.setFiles({ name: "sales.csv", mimeType: "text/csv", buffer: Buffer.from("region,sales\nEast,10\nEast,20\n") });
        await page.getByRole("button", { name: "从本轮移除 sales.csv" }).waitFor();
        await page.setViewportSize({ width: 1160, height: 850 });
        await input.fill("按地区汇总");
        expect(await run.isDisabled()).toBe(true);
        await page.getByText("在「文件」页加入或选择一个运行 Agent。", { exact: true }).waitFor();
        await panel.getByRole("button", { name: "可加入的 Agent 版本" }).click();
        await panel.getByRole("option", { name: "销售报表 · v1" }).click();
        await panel.getByRole("button", { name: "加入空间" }).click();
        await vi.waitFor(async () => expect(await run.isEnabled()).toBe(true));
        // 读取真实启动请求的会话 ID，避免通过页面文字推断运行归属。
        const created = page.waitForResponse(response => response.url().endsWith("/api/workbench/sessions") && response.request().method() === "POST");
        await run.click();
        first = await done((await (await created).json()).data.id);
        expect(first.turns.at(-1), JSON.stringify(first)).toMatchObject({ status: "succeeded" });
        current = (await detail()).files.find(file => file.name === "sales.csv")!;
        const [download] = await Promise.all([page.waitForEvent("download"), panel.getByRole("link", { name: "下载报表" }).click()]);
        expect(await readFile((await download.path())!, "utf8")).toContain("East,30");
        const previousName = download.suggestedFilename();
        await page.getByRole("button", { name: "在 销售运营 新聊天" }).click();
        expect(await page.getByRole("button", { name: "从本轮移除 sales.csv" }).count()).toBe(0);
        await panel.getByLabel("上传文件").setInputFiles({ name: "next.csv", mimeType: "text/csv", buffer: Buffer.from("region,sales\nEast,33\n") });
        await page.getByRole("button", { name: "从本轮移除 next.csv" }).waitFor();
        await panel.getByRole("button", { name: `带入本轮 ${previousName}` }).click();
        await page.getByRole("button", { name: `从本轮移除 ${previousName}` }).waitFor();
        await input.fill("计算环比");
        const nextCreated = page.waitForResponse(response => response.url().endsWith("/api/workbench/sessions") && response.request().method() === "POST");
        await run.click();
        second = await done((await (await nextCreated).json()).data.id);
        const [comparison] = await Promise.all([page.waitForEvent("download"), panel.getByRole("listitem").filter({ hasText: "当前对话" }).getByRole("link", { name: "下载报表" }).click()]);
        expect(await readFile((await comparison.path())!, "utf8")).toContain("East,33,30,10.00");
      } finally {
        await browser.close();
        gateway.closeAllConnections(); web.closeAllConnections();
        await Promise.all([new Promise<void>(resolve => gateway.close(() => resolve())), new Promise<void>(resolve => web.close(() => resolve()))]);
      }
    } else {
      await api(`${rootPath}/agents`, { versionId: version.id });
      current = await upload("sales.csv", "region,sales\nEast,10\nEast,20\n");
      first = await submit(await workspaceSession(), "按地区汇总", [current.id]);
      expect(first.turns.at(-1), JSON.stringify(first)).toMatchObject({ status: "succeeded" });
      const priorRun = (await detail()).runs.find(run => run.sessionId === first.id)!;
      const currentWeek = await upload("next.csv", "region,sales\nEast,33\n");
      second = await submit(await workspaceSession(), "计算环比", [currentWeek.id, priorRun.outputId!]);
    }
    expect(first.turns.at(-1), JSON.stringify(first)).toMatchObject({ status: "succeeded", reply: expect.stringContaining("报表已保存") });
    const initial = (await detail()).runs.find(run => run.sessionId === first.id)!;
    expect(initial).toMatchObject({ status: "succeeded", inputIds: [current.id], turnId: first.turns.at(-1)?.id });
    expect(second.id).not.toBe(first.id);
    expect(second.turns.at(-1)?.status, JSON.stringify(second.turns.at(-1)?.error)).toBe("succeeded");
    const compared = (await detail()).runs.find(run => run.sessionId === second.id)!;
    expect(compared.inputIds[1]).toBe(initial.outputId);
    expect(await (await fetch(`${baseUrl}${rootPath}/files/${compared.outputId}`)).text()).toContain("East,33,30,10.00");
    const foreign = await upload("foreign.csv", "region,sales\nEast,1\n", `/api/agent-spaces/${other.id}`);
    const calls = provider.requests.length;
    const denied = await submit(await workspaceSession(), "使用其他空间资料", [foreign.id]);
    expect(denied.turns.at(-1)?.status).toBe("failed");
    expect(provider.requests).toHaveLength(calls);
    const broken = await upload("broken.csv", "region,sales\nEast,invalid\n");
    const failed = await submit(await workspaceSession(), "汇总损坏的 CSV", [broken.id]);
    expect(failed.turns.at(-1)?.status).toBe("failed");
    expect((await detail()).files.find(file => file.id === broken.id)).toMatchObject({ trashed: false });
    expect((await detail()).runs.find(run => run.sessionId === failed.id)?.outputId).toBeNull();
    const cancelled = await workspaceSession();
    const cancelledTurn = randomUUID();
    const modelCalls = provider.requests.length;
    provider.state.hold = true;
    try {
      await api(`/api/workbench/sessions/${cancelled.id}/messages`, { revision: cancelled.revision, turnId: cancelledTurn, message: "取消中的汇总", spaceRun: { versionId: version.id, inputIds: [current.id] } });
      await vi.waitFor(() => expect(provider.requests).toHaveLength(modelCalls + 1), { timeout: 15_000 });
      await api(`/api/workbench/sessions/${cancelled.id}/turns/${cancelledTurn}/cancel`, {});
      expect((await done(cancelled.id)).turns.at(-1)?.status).toBe("cancelled");
      await vi.waitFor(async () => {
        expect((await detail()).runs.find(run => run.turnId === cancelledTurn)).toMatchObject({ status: "failed", error: "SPACE_RUN_CANCELLED", outputId: null });
        expect(provider.state.abortedHolds).toBe(1);
      }, { timeout: 15_000 });
    } finally { provider.state.hold = false; }
    const deleting = await submit(await workspaceSession(), "申请删除", [current.id]);
    const waiting = (await detail()).runs.find(run => run.sessionId === deleting.id)!;
    expect(waiting).toMatchObject({ status: "waiting", deleteId: current.id });
    expect((await fetch(`${baseUrl}${rootPath}/files/${current.id}`)).status).toBe(200);
    await api(`${rootPath}/runs/${waiting.id}/decision`, { approved: true });
    expect((await fetch(`${baseUrl}${rootPath}/files/${current.id}`)).status).toBe(404);
    await api(`${rootPath}/files/${current.id}/restore`, {});
    expect((await fetch(`${baseUrl}${rootPath}/files/${current.id}`)).status).toBe(200);
  } finally { await qa?.close(); await provider.close(); await rm(root, { recursive: true, force: true }); }
}, 90_000);
