import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinNodeRegistry } from "@orbit/workflow-core";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { createBffHttpServer } from "../../src/server.js";
import { createStaticWebFixture } from "../helpers/static-web-fixture.mjs";
import { cleanupFixture, listenHttp, startAgentProcess, stopAgent } from "../helpers/workflow-http-fixture.js";
import { createTestDraft } from "../unit/workflows/test-fixtures.js";

const close = (server: Server) => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });

const browserEnabled = process.env.ORBIT_BROWSER_EXECUTABLE || process.env.ORBIT_WORKFLOW_REGRESSION_BROWSER_SMOKE === "1";

it.skipIf(!browserEnabled)("Chromium：保存回归用例并比较真实发布版本和当前草稿", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-workflow-regression-"));
  const cleanup: Array<() => Promise<unknown>> = [() => rm(root, { recursive: true, force: true })];
  try {
    const serviceToken = randomUUID().replaceAll("-", "");
    const agent = await startAgentProcess(root, serviceToken, 0, { env: { AGENT_MODE: "local" } });
    cleanup.push(() => stopAgent(agent.child));
    const bff = await createBffHttpServer({
      agentBaseUrl: agent.baseURL, agentServiceToken: serviceToken, filePath: join(root, "business.json"),
      workflowDataRoot: join(root, "workflow"), skillDataRoot: join(root, "skills"), identity: { mode: "local" },
    });
    cleanup.push(() => close(bff));
    const backend = await listenHttp(bff);
    const webServer = createStaticWebFixture();
    cleanup.push(() => close(webServer));
    const web = await listenHttp(webServer);
    const proxy = createServer((req, res) => {
      const path = req.url ?? "/";
      const upstream = request(new URL(path, path.startsWith("/api/") ? backend : web), { method: req.method, headers: req.headers }, response => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      });
      upstream.on("error", () => res.destroy());
      res.on("close", () => upstream.destroy());
      req.pipe(upstream);
    });
    cleanup.push(() => close(proxy));
    const origin = await listenHttp(proxy);
    const draft = { ...createTestDraft("sales-regression"), name: "销售报告回归" };
    const [start, end] = draft.nodes;
    if (start.kind !== "builtin" || start.type !== "start" || end.kind !== "builtin" || end.type !== "end") throw new Error("Missing workflow boundaries");
    start.config.inputs = [
      { id: "amount", name: "金额", dataType: "number", required: true },
      { id: "adjusted", name: "调整金额", dataType: "number", required: true },
    ];
    start.ports = builtinNodeRegistry.get("start")!.createPorts(start.config);
    end.config.outputs = [{ id: "total", name: "合计", value: { scope: "workflow-input", inputId: "amount" } }];
    end.ports = builtinNodeRegistry.get("end")!.createPorts(end.config);
    const api = `${origin}/api/workflows`;
    const send = async (method: string, url: string, data: object, status: number) => {
      const response = await fetch(url, { method, body: JSON.stringify(data), headers: { "Content-Type": "application/json", Origin: origin } });
      expect(response.status, await response.clone().text()).toBe(status);
      return (await response.json()).data;
    };
    await send("POST", api, { draft }, 201);
    const version = await send("POST", `${api}/${draft.id}/publish`, { expectedRevision: 0 }, 201);
    end.config.outputs[0].value = { scope: "workflow-input", inputId: "adjusted" };
    await send("PUT", `${api}/${draft.id}`, { draft, expectedRevision: 0 }, 200);
    await send("POST", `${api}/${draft.id}/publish`, { expectedRevision: 1 }, 201);

    const browser = await chromium.launch({ executablePath: process.env.ORBIT_BROWSER_EXECUTABLE });
    cleanup.push(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    page.setDefaultTimeout(12_000);
    const open = async () => {
      await page.goto(`${origin}/studio`);
      await page.getByRole("button", { name: "Workflow", exact: true }).click();
      await page.getByRole("button", { name: draft.name, exact: true }).click();
      await page.locator(".react-flow__edge-path").waitFor({ state: "attached" });
      await page.getByRole("button", { name: "发布", exact: true }).click();
      await page.getByText("发布前回归", { exact: true }).click();
      return page.getByRole("region", { name: "发布前回归" });
    };
    const regression = await open();
    const text = JSON.stringify([
      { name: "正常汇总", inputs: { amount: 30, adjusted: 33 }, expected: { total: 30 } },
      { name: "缺少金额", inputs: { adjusted: 33 }, expectedError: "WORKFLOW_RUN_INPUT_INVALID" },
      { name: "空表汇总", inputs: { amount: 0, adjusted: 0 }, expected: { total: 0 } },
    ]);
    await regression.getByRole("textbox", { name: "回归用例 JSON" }).fill(text);
    await regression.getByRole("button", { name: "保存用例" }).click();
    await regression.getByText("已保存 3 条用例。", { exact: true }).waitFor();
    await page.evaluate(() => localStorage.removeItem("orbit:workflow-regression:v1:sales-regression"));
    await open();
    expect(await regression.getByRole("textbox", { name: "回归用例 JSON" }).inputValue()).toBe(text);
    await regression.getByRole("button", { name: "基准版本", exact: true }).click();
    await page.getByRole("option", { name: "v1", exact: true }).click();
    const requests: unknown[] = [];
    page.on("request", req => {
      if (req.method() === "POST" && req.url() === `${api}/${draft.id}/regression/run`) requests.push(req.postDataJSON());
    });
    await regression.getByRole("button", { name: "运行回归" }).click();
    await regression.getByText("回归已结束。", { exact: true }).waitFor({ timeout: 30_000 });
    const changed = regression.getByRole("article", { name: "正常汇总" });
    await changed.getByText(/结果有变化/).waitFor();
    await changed.getByText("发布版本 · 通过", { exact: true }).waitFor();
    await changed.getByText("当前草稿 · 未达预期", { exact: true }).click();
    await changed.getByText(/"total": 33/).waitFor();
    const rejected = regression.getByRole("article", { name: "缺少金额" });
    await rejected.getByText("当前草稿 · 通过", { exact: true }).click();
    await rejected.locator("details[open]").getByText(/WORKFLOW_RUN_INPUT_INVALID/).waitFor();
    await regression.getByRole("article", { name: "空表汇总" }).getByText(/结果一致/).waitFor();
    expect(requests).toEqual([{ expectedRevision: 1, suiteId: expect.any(String) }]);
    expect((await (await fetch(`${api}/${draft.id}/regression`)).json()).data).toMatchObject({
      baselineVersionId: version.id, result: { status: "failed", revision: 1, failures: [{ name: "正常汇总", reason: "draft" }] },
    });
    const draftResult = changed.locator("details[open]");
    const runId = (await draftResult.getByText(/^运行 ID /).innerText()).replace("运行 ID ", "");
    const [definition] = await Promise.all([
      page.waitForResponse(response => response.url() === `${origin}/api/workflow-runs/${runId}/definition`),
      draftResult.getByRole("button", { name: "打开运行详情" }).click(),
    ]);
    expect((await definition.json()).data).toMatchObject({ id: draft.id, revision: 1 });
    await page.getByText("只读运行预览", { exact: true }).waitFor();
    await page.getByRole("region", { name: "运行控制台" }).getByRole("button", { name: "查看运行节点" }).waitFor();
  } finally { await cleanupFixture(cleanup); }
}, 75_000);
