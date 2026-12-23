import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { createBffHttpServer } from "../../src/server.js";
import { createStaticWebFixture } from "../helpers/static-web-fixture.mjs";
import { cleanupFixture, listenHttp, startAgentProcess, stopAgent } from "../helpers/workflow-http-fixture.js";
import { startModelProvider } from "../../../agent-cli/test/fixtures/model-provider.js";
import { readSkillZip } from "../../../web-console/src/features/skills/skill-zip.js";

const close = (server: Server) => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
const enabled = process.env.ORBIT_LOCAL_SKILL_BROWSER_SMOKE === "1";

it.skipIf(!enabled)("Chrome：创建、安装、试跑和重新导入本机 Skill", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-skill-factory-"));
  const cleanup: (() => Promise<unknown>)[] = [() => rm(root, { recursive: true, force: true })];
  try {
    const provider = await startModelProvider({ textOnly: true, text: body => JSON.stringify(body).includes("Use shipment for 出货") ? "shipment" : "dispatch" });
    cleanup.push(provider.close);
    const token = randomUUID();
    const skillDataRoot = join(root, "skills");
    const agent = await startAgentProcess(root, token, 0, { env: {
      AGENT_MODE: "local", SKILLHUB_DATA_ROOT: skillDataRoot, MODEL_ID: "skill-factory-test",
      OPENAI_API_KEY: "local-fixture-key", OPENAI_BASE_URL: provider.baseUrl,
    } });
    cleanup.push(() => stopAgent(agent.child));
    const bff = await createBffHttpServer({ agentBaseUrl: agent.baseURL, agentServiceToken: token,
      filePath: join(root, "product.json"), workflowDataRoot: join(root, "workflows"), skillDataRoot, identity: { mode: "local" } });
    cleanup.push(() => close(bff));
    const backend = await listenHttp(bff);
    const webServer = createStaticWebFixture();
    cleanup.push(() => close(webServer));
    const web = await listenHttp(webServer);
    const proxy = createServer((req, res) => {
      const pathname = req.url ?? "/";
      const upstream = request(new URL(pathname, pathname.startsWith("/api/") ? backend : web), { method: req.method, headers: req.headers }, response => {
        res.writeHead(response.statusCode ?? 502, response.headers); response.pipe(res);
      });
      upstream.on("error", () => res.destroy()); req.pipe(upstream);
    });
    cleanup.push(() => close(proxy));
    const origin = await listenHttp(proxy);
    const browser = await chromium.launch({ executablePath: process.env.ORBIT_BROWSER_EXECUTABLE });
    cleanup.push(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    page.setDefaultTimeout(12_000);
    await page.goto(`${origin}/studio`);
    await page.getByRole("button", { name: "Skills", exact: true }).click();
    await page.getByRole("button", { name: "新建 Skill", exact: true }).click();
    const create = page.getByRole("form", { name: "新建 Skill", exact: true });
    const checkCreateLayout = async (columns: number) => {
      const [id, name, version, description, body, reference, save, close] = await Promise.all([
        create.getByLabel("技能 ID"), create.getByLabel("显示名称"), create.getByLabel("版本", { exact: true }),
        create.getByLabel("何时使用"), create.getByLabel("Skill 说明"), create.getByLabel("参考文本（可选）"),
        create.getByRole("button", { name: "保存到本机" }), create.getByRole("button", { name: "关闭" }),
      ].map(async field => (await field.boundingBox())!));
      expect(new Set([id.y, name.y, version.y]).size).toBe(columns === 3 ? 1 : 3);
      expect(description.y).toBeGreaterThan(version.y);
      expect(body.y).toBeGreaterThan(description.y);
      expect(reference.y).toBeGreaterThan(body.y);
      expect(save.y).toBeGreaterThan(reference.y);
      expect([description.x, body.x, reference.x, save.x]).toEqual([id.x, id.x, id.x, id.x]);
      expect([body.width, reference.width]).toEqual([description.width, description.width]);
      expect(close.y).toBe(save.y);
    };
    await checkCreateLayout(3);
    await page.setViewportSize({ width: 390, height: 844 });
    await checkCreateLayout(1);
    await page.setViewportSize({ width: 1280, height: 820 });
    await create.getByLabel("技能 ID").fill("shipment-guide");
    await create.getByLabel("显示名称").fill("出货术语");
    await create.getByLabel("何时使用").fill("翻译销售文档时使用");
    await create.getByLabel("Skill 说明").fill("Use shipment for 出货");
    await create.getByLabel("参考文本（可选）").fill("订单：order");
    const [saved] = await Promise.all([
      page.waitForResponse(response => response.url() === `${origin}/api/skills/local-packages` && response.request().method() === "POST"),
      create.getByRole("button", { name: "保存到本机", exact: true }).click(),
    ]);
    expect(saved.status(), await saved.text()).toBe(201);
    const card = page.locator(".orbit-resource-card").filter({ has: page.getByRole("heading", { name: "出货术语", exact: true }) });
    const [installed] = await Promise.all([
      page.waitForResponse(response => response.url() === `${origin}/api/skills/shipment-guide/install` && response.request().method() === "POST"),
      card.getByRole("button", { name: "安装", exact: true }).click(),
    ]);
    expect(installed.status(), await installed.text()).toBe(200);
    await page.getByRole("button", { name: "Agent", exact: true }).click();
    await page.getByRole("button", { name: "新建 Agent", exact: true }).click();
    await page.locator("#agent-name").fill("术语试跑 Agent");
    await page.getByLabel(/系统提示/).fill("Translate sales text.");
    await page.getByRole("button", { name: "高级：模型引用", exact: true }).click();
    await page.getByLabel("模型引用", { exact: true }).fill("skill-factory-test");
    await page.getByRole("button", { name: "技能 · 已绑定 0 项", exact: true }).click();
    await page.getByRole("checkbox", { name: "出货术语", exact: true }).click();
    const [created] = await Promise.all([
      page.waitForResponse(response => response.url() === `${origin}/api/agents` && response.request().method() === "POST"),
      page.getByRole("button", { name: "创建 Agent", exact: true }).click(),
    ]);
    expect(created.status(), await created.text()).toBe(201);
    const profile = (await created.json()).agent;
    expect(profile.skills).toEqual([expect.objectContaining({ skillId: "shipment-guide", version: "1.0.0" })]);
    await page.getByRole("dialog", { name: "Agent 详情" }).getByRole("button", { name: "在对话中打开" }).click();
    await page.getByRole("button", { name: "Agent 配置", exact: true }).click();
    await page.getByRole("dialog", { name: "Agent 配置" }).getByRole("tab", { name: "试跑", exact: true }).click();
    await page.getByLabel("测试输入 · JSON").fill(JSON.stringify({ message: "出货" }));
    const [trial] = await Promise.all([
      page.waitForResponse(response => response.url() === `${origin}/api/agents/${profile.id}/tests` && response.request().method() === "POST"),
      page.getByRole("button", { name: "开始试跑", exact: true }).click(),
    ]);
    expect(trial.ok(), await trial.text()).toBe(true);
    await expect.poll(() => provider.requests.some(item => JSON.stringify(item.body).includes("Use shipment for 出货"))).toBe(true);
    const runId = (await trial.json()).data.run.id;
    await expect.poll(async () => (await (await page.request.get(`${origin}/api/workflow-runs/${runId}`)).json()).data?.status, { timeout: 10_000 }).toBe("succeeded");
    await page.getByText("运行成功", { exact: true }).first().waitFor();
    await page.getByRole("dialog", { name: "Agent 配置" }).getByRole("button", { name: "返回对话", exact: true }).click();
    await page.getByRole("button", { name: "Skills", exact: true }).click();
    await page.getByRole("button", { name: "出货术语", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "技能详情", exact: true });
    const [download] = await Promise.all([page.waitForEvent("download"), drawer.getByRole("button", { name: "下载技能 ZIP", exact: true }).click()]);
    expect(download.suggestedFilename()).toBe("shipment-guide-1.0.0.zip");
    const zip = await readFile((await download.path())!);
    await drawer.getByRole("button", { name: "关闭技能详情", exact: true }).first().click();
    await page.getByRole("button", { name: "导入技能 ZIP", exact: true }).click();
    const form = page.getByRole("form", { name: "导入技能 ZIP", exact: true });
    await form.getByText("未选择文件", { exact: true }).waitFor();
    const [fileChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      form.getByText("选择技能 ZIP", { exact: true }).click(),
    ]);
    await fileChooser.setFiles({ name: "invalid.zip", mimeType: "application/zip", buffer: Buffer.from("invalid ZIP") });
    await form.getByRole("alert").getByText(/无法读取技能 ZIP/).waitFor();
    await form.getByText("invalid.zip", { exact: true }).waitFor();
    expect(await form.getByRole("button", { name: "保存到本机", exact: true }).isDisabled()).toBe(true);
    await form.getByLabel("选择技能 ZIP").setInputFiles({ name: download.suggestedFilename(), mimeType: "application/zip", buffer: zip });
    await form.getByText(download.suggestedFilename(), { exact: true }).waitFor();
    expect(await form.getByText("invalid.zip", { exact: true }).count()).toBe(0);
    await form.getByText("references/notes.txt", { exact: true }).click();
    await form.getByText("订单：order", { exact: true }).waitFor();
    await form.getByRole("button", { name: "保存到本机", exact: true }).click();
    await form.waitFor({ state: "hidden" });
    expect(await page.getByRole("button", { name: "出货术语", exact: true }).count()).toBe(1);
    await page.getByRole("button", { name: "新建 Skill", exact: true }).click();
    await create.getByLabel("技能 ID").fill("shipment-guide");
    await create.getByLabel("显示名称").fill("出货术语");
    await create.getByLabel("版本", { exact: true }).fill("2.0.0");
    await create.getByLabel("何时使用").fill('需要保留 "shipment" 时使用');
    await create.getByLabel("Skill 说明").fill("Use dispatch for 出货");
    await create.getByRole("button", { name: "保存到本机", exact: true }).click();
    await create.waitFor({ state: "hidden" });
    await card.getByText("已安装", { exact: true }).waitFor();
    const catalog = await (await page.request.get(`${origin}/api/skills`)).json();
    expect(catalog.skills.find((item: { id: string }) => item.id === "shipment-guide")).toMatchObject({ installedVersion: "1.0.0", versions: ["2.0.0", "1.0.0"] });
    const audit = await (await page.request.get(`${origin}/api/skills/audit`)).json();
    expect(audit.events[0]).toMatchObject({ action: "upload", skillId: "shipment-guide", version: "2.0.0" });
    await card.getByRole("button", { name: "出货术语 安装版本", exact: true }).click();
    await page.getByRole("option", { name: "v2.0.0", exact: true }).click();
    const [upgraded] = await Promise.all([
      page.waitForResponse(response => response.url() === `${origin}/api/skills/shipment-guide/install` && response.request().method() === "POST"),
      card.getByRole("button", { name: "切换到 2.0.0", exact: true }).click(),
    ]);
    expect(upgraded.status(), await upgraded.text()).toBe(200);
    expect((await upgraded.json()).skill.installedVersion).toBe("2.0.0");
    const agents = await (await page.request.get(`${origin}/api/agents`)).json();
    expect(agents.agents.find((item: { id: string }) => item.id === profile.id).skills).toMatchObject([{ version: "1.0.0" }]);
    await card.getByRole("button", { name: "出货术语", exact: true }).click();
    await drawer.getByRole("button", { name: "下载版本", exact: true }).click();
    await page.getByRole("option", { name: "v1.0.0", exact: true }).click();
    const [oldZip] = await Promise.all([page.waitForEvent("download"), drawer.getByRole("button", { name: "下载技能 ZIP", exact: true }).click()]);
    expect(oldZip.suggestedFilename()).toBe("shipment-guide-1.0.0.zip");
    const downloadedVersion = await readSkillZip(new Blob([new Uint8Array(await readFile((await oldZip.path())!))]));
    expect(downloadedVersion.files.find(file => file.path === "SKILL.md")?.content).toContain("Use shipment for 出货");
  } finally { await cleanupFixture(cleanup); }
}, 75_000);
