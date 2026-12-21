import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { expect } from "vitest";
import type { AgentSpaceDetail, AgentSpaceFile, WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { createKeycloakFixture } from "./keycloak-fixture.js";
import type { startModelProvider } from "../../../agent-cli/test/fixtures/model-provider.js";

/** Exercises a fixed organization version through the browser, real model control and the Docker CSV sandbox. */
export async function verifyOrganizationSpaceCsv({ baseURL, identity, modelReference, upstream, key, restart }: {
  baseURL: string; identity: Awaited<ReturnType<typeof createKeycloakFixture>>; modelReference: string;
  upstream: Awaited<ReturnType<typeof startModelProvider>>; key: string; restart: () => Promise<void>;
}) {
  const studio = `${baseURL}/studio`;
  const root = `${baseURL}/api/organization-agent-spaces`;
  const sessions = `${baseURL}/api/organization-workbench/sessions`;
  const browser = await chromium.launch({ executablePath: process.env.ORBIT_BROWSER_EXECUTABLE });
  try {
    const open = async (user: string) => {
      const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });
      page.setDefaultTimeout(15_000);
      await page.goto(studio);
      await page.getByRole("link", { name: "登录", exact: true }).click();
      const credentials = identity.browserCredentials(user);
      const username = page.locator('input[name="username"]'), password = page.locator('input[name="password"]');
      const submit = page.locator('button[type="submit"], input[type="submit"]').first();
      await username.fill(credentials.username);
      if (!(await password.isVisible())) await submit.click();
      await password.fill(credentials.password);
      await submit.click();
      await page.getByRole("button", { name: "组织空间", exact: true }).click();
      return page;
    };
    const owner = await open("alice"), runner = await open("bob");
    const post = (page: typeof owner, endpoint: string, body: object) => page.request.post(endpoint, { data: body, headers: { Origin: baseURL } });
    const name = "组织销售报表";
    const agents = `${baseURL}/api/organization-agents`;
    await owner.getByRole("button", { name: "Agent 配置", exact: true }).click();
    await owner.getByLabel("Agent 名称", { exact: true }).fill(name);
    await owner.getByLabel("Agent 职责", { exact: true }).fill("按要求汇总或计算环比。");
    await owner.getByRole("button", { name: "模型连接", exact: true }).click();
    await owner.getByRole("option", { name: "组织模型 · 修订 1", exact: true }).click();
    const [agent] = await Promise.all([
      owner.waitForResponse(response => response.url() === agents && response.request().method() === "POST"),
      owner.getByRole("button", { name: "保存 Agent 草稿", exact: true }).click(),
    ]);
    expect(agent.status(), await agent.text()).toBe(201);
    const { data: profile } = await agent.json();
    const [published] = await Promise.all([
      owner.waitForResponse(response => response.url() === `${agents}/${profile.id}/versions` && response.request().method() === "POST"),
      owner.getByRole("button", { name: "发布 Agent 版本", exact: true }).click(),
    ]);
    expect(published.status(), await published.text()).toBe(201);
    const { data: version } = await published.json();
    expect(version.modelId).toBe(modelReference);
    await owner.getByRole("button", { name: "组织空间", exact: true }).click();
    await owner.getByLabel("新空间名称").fill(name);
    const created = owner.waitForResponse(response => response.url() === root && response.request().method() === "POST");
    await owner.getByRole("button", { name: "创建空间", exact: true }).click();
    const { data: space } = await (await created).json();
    const spaceURL = `${root}/${space.id}`;
    const runnerSession = await (await runner.request.get(`${baseURL}/api/auth/session`)).json();
    expect((await post(owner, `${spaceURL}/members`, { subject: runnerSession.user.subject, role: "runner" })).status()).toBe(200);
    await owner.getByRole("button", { name: "在空间中新建对话", exact: true }).click();
    const ownerPanel = owner.getByRole("complementary", { name });
    await ownerPanel.getByRole("button", { name: "可加入的 Agent 版本" }).click();
    await owner.getByRole("option", { name: `${name} · v1`, exact: true }).click();
    await ownerPanel.getByRole("button", { name: "加入空间", exact: true }).click();
    await ownerPanel.getByRole("button", { name: "移出所选 Agent", exact: true }).waitFor();
    async function upload(file: string, csv: string): Promise<AgentSpaceFile> {
      const [chooser] = await Promise.all([owner.waitForEvent("filechooser"), ownerPanel.getByRole("button", { name: /拖放或选择文件/ }).click()]);
      const [uploaded] = await Promise.all([
        owner.waitForResponse(reply => reply.url() === `${spaceURL}/files` && reply.request().method() === "POST"),
        chooser.setFiles({ name: file, mimeType: "text/csv", buffer: Buffer.from(csv) }),
      ]);
      expect(uploaded.status()).toBe(200);
      return (await uploaded.json()).data;
    }
    const previous = await upload("previous.csv", "region,sales\nEast,10\nEast,20\n");
    await upload("current.csv", "region,sales\nEast,33\n");
    await runner.getByRole("button", { name: "刷新空间", exact: true }).click();
    await runner.getByRole("button", { name: "在空间中新建对话", exact: true }).click();
    const panel = runner.getByRole("complementary", { name });
    const message = runner.getByRole("textbox", { name: "消息", exact: true });
    const conversation = runner.getByRole("region", { name: "会话消息" });
    await panel.waitFor();
    for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 1024 }, { width: 390, height: 844 }]) {
      await runner.setViewportSize(viewport);
      const rail = (await panel.boundingBox())!;
      const chat = (await conversation.boundingBox())!;
      expect(rail.x).toBeGreaterThanOrEqual(chat.x + chat.width);
      expect(rail.y).toBeCloseTo(chat.y);
      expect(rail.x + rail.width).toBeLessThanOrEqual(viewport.width);
      await runner.getByRole("button", { name: "收起 Agent 空间", exact: true }).click();
      expect(await panel.isVisible()).toBe(false);
      expect((await conversation.boundingBox())!.width).toBeGreaterThan(chat.width);
      await runner.getByRole("button", { name: "展开 Agent 空间", exact: true }).click();
      expect((await panel.boundingBox())!.width).toBeCloseTo(rail.width);
    }
    const download = async (prompt: string, csv: string) => {
      await message.fill(prompt);
      const [created, accepted] = await Promise.all([
        runner.waitForResponse(response => response.url() === sessions && response.request().method() === "POST"),
        runner.waitForResponse(response => response.url().startsWith(`${sessions}/`) && response.url().endsWith("/messages") && response.request().method() === "POST"),
        runner.getByRole("button", { name: "运行任务", exact: true }).click(),
      ]);
      expect(created.status(), await created.text()).toBe(201);
      expect(accepted.status(), await accepted.text()).toBe(202);
      const { data: session } = await created.json();
      let turn: WorkbenchSessionView["turns"][number] | undefined;
      await expect.poll(async () => {
        const response = await runner.request.get(`${sessions}/${session.id}`);
        expect(response.ok(), await response.text()).toBe(true);
        const result = await response.json();
        turn = result.data.turns.at(-1);
        return Boolean(turn && turn.status !== "running");
      }, { timeout: 18_000, interval: 500 }).toBe(true);
      expect(turn?.status, `回合 ${turn?.error?.message ?? ""}，模型调用数 ${upstream.requests.length}`).toBe("succeeded");
      const link = panel.getByRole("listitem").filter({ hasText: "当前对话" }).getByRole("link", { name: "下载报表", exact: true });
      await link.waitFor();
      const [report] = await Promise.all([runner.waitForEvent("download"), link.click()]);
      expect(await readFile((await report.path())!, "utf8")).toBe(csv);
      return report.suggestedFilename();
    };
    await panel.getByRole("button", { name: "带入本轮 previous.csv", exact: true }).click();
    const prior = await download("汇总上期", "group,total\r\nEast,30\r\n");
    await runner.reload();
    await conversation.getByText("汇总上期", { exact: true }).waitFor();
    const ownerSessions = await owner.request.get(sessions);
    expect(ownerSessions.status(), await ownerSessions.text()).toBe(200);
    expect((await ownerSessions.json()).data.items).toEqual([]);
    await runner.getByRole("button", { name: "新聊天", exact: true }).click();
    await runner.getByLabel("工作区", { exact: true }).selectOption({ label: name });
    await panel.getByRole("button", { name: "带入本轮 current.csv", exact: true }).click();
    await panel.getByRole("button", { name: `带入本轮 ${prior}`, exact: true }).click();
    await download("比较本期与上期", "group,current,previous,change_pct\r\nEast,33,30,10.00\r\n");
    expect(upstream.requests).toHaveLength(2);
    expect(upstream.requests.every(request => request.headers.authorization === `Bearer ${key}` && !JSON.stringify(request.body).includes("East"))).toBe(true);

    // Stop the BFF while the real model request is in flight. The persisted run and turn must converge without a report.
    const runChat = await post(runner, sessions, { modelId: "space-csv", workspaceId: space.id });
    expect(runChat.status()).toBe(201);
    const { data: chat } = await runChat.json();
    const runPath = `${sessions}/${chat.id}`;
    const input = { revision: chat.revision, turnId: randomUUID(), message: "重启期间汇总", spaceRun: { versionId: version.id, inputIds: [previous.id] } };
    upstream.state.hold = true;
    const interrupted = upstream.state.interruptedResponses;
    try {
      expect((await post(runner, `${runPath}/messages`, input)).status()).toBe(202);
      await expect.poll(() => upstream.requests.length, { timeout: 10_000 }).toBe(3);
      await restart();
      const reopened: WorkbenchSessionView = (await (await runner.request.get(runPath)).json()).data;
      expect(reopened.turns.at(-1)?.status).toBe("interrupted");
      const detail: AgentSpaceDetail = (await (await runner.request.get(`${spaceURL}/workbench`)).json()).data;
      expect(detail.runs.find(run => run.turnId === input.turnId)).toMatchObject({ status: "failed", error: "SPACE_RUN_INTERRUPTED", outputId: null });
      expect((await (await post(runner, `${runPath}/messages`, input)).json()).data.replayed).toBe(true);
      await expect.poll(() => upstream.state.interruptedResponses).toBe(interrupted + 1);
      expect(upstream.requests).toHaveLength(3);
    } finally { upstream.state.hold = false; }
  } finally { await browser.close(); }
}
