import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { expect } from "vitest";

/** 通过真实 OIDC 登录，在个人空间中下载报表，并在另一条会话中复用该报表。 */
export async function verifyPersonalWorkbenchBrowser(baseURL: string, credentials: { username: string; password: string }, versionId: string) {
  const browser = await chromium.launch({ executablePath: process.env.ORBIT_BROWSER_EXECUTABLE });
  try {
    // 证书由本轮隔离 runner 签发，Node 服务仍按该 CA 校验 TLS。
    const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(12_000);
    const studio = `${baseURL}/studio`;
    await page.goto(studio);
    await page.getByRole("link", { name: "登录", exact: true }).click();
    const username = page.locator('input[name="username"]');
    const password = page.locator('input[name="password"]');
    const submit = page.locator('button[type="submit"], input[type="submit"]').first();
    await username.fill(credentials.username);
    if (!(await password.isVisible())) await submit.click();
    await password.fill(credentials.password);
    await submit.click();
    await page.waitForURL(studio);
    const session = await page.request.get(`${baseURL}/api/auth/session`);
    expect(session.status()).toBe(200);
    expect(await session.json()).toMatchObject({ scope: "personal", organizations: [] });

    const space = "浏览器销售空间";
    await page.getByLabel("新空间名称").fill(space);
    await page.getByRole("button", { name: "创建空间", exact: true }).click();
    await page.getByLabel("加入发布版本").selectOption(versionId);
    await page.getByRole("button", { name: "加入空间", exact: true }).click();
    await page.getByRole("button", { name: "移出空间", exact: true }).waitFor();
    await page.getByRole("button", { name: "在空间中新建对话", exact: true }).click();
    const panel = page.getByRole("complementary", { name: space, exact: true });
    const message = page.getByRole("textbox", { name: "消息", exact: true });
    const upload = async (name: string, csv: string) => {
      await panel.getByLabel("上传文件", { exact: true }).setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(csv) });
      await page.getByRole("button", { name: `从本轮移除 ${name}`, exact: true }).waitFor();
    };
    const run = async (prompt: string, expectedCsv: string) => {
      await message.fill(prompt);
      await page.getByRole("button", { name: "运行任务", exact: true }).click();
      const link = panel.getByRole("listitem").filter({ hasText: "当前对话" }).getByRole("link", { name: "下载报表", exact: true });
      const [report] = await Promise.all([page.waitForEvent("download"), link.click()]);
      expect(await readFile((await report.path())!, "utf8")).toBe(expectedCsv);
      return report.suggestedFilename();
    };
    await upload("browser-previous.csv", "region,sales\nEast,10\nEast,20\n");
    const firstPrompt = "浏览器汇总上期";
    const previous = await run(firstPrompt, "group,total\r\nEast,30\r\n");
    await page.reload();
    await page.getByRole("region", { name: "会话消息" }).getByText(firstPrompt, { exact: true }).waitFor();
    await page.getByRole("button", { name: "新聊天", exact: true }).click();
    await page.getByLabel("工作区", { exact: true }).selectOption({ label: space });
    await upload("browser-current.csv", "region,sales\nEast,33\n");
    await panel.getByRole("button", { name: `带入本轮 ${previous}`, exact: true }).click();
    await run("环比本期与历史", "group,current,previous,change_pct\r\nEast,33,30,10.00\r\n");
  } finally { await browser.close(); }
}
