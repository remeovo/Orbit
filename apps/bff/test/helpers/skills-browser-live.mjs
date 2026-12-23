import { readFile } from "node:fs/promises";
import { expect } from "vitest";
import { browserOrganizationContext } from "@orbit/runtime-contracts";
import { writeSkillZip } from "../../../web-console/src/features/skills/skill-zip.ts";
import { verifyOrganizationSkillDraftBrowser } from "./skill-drafts-browser-live.mjs";
import { organizationSkillFixture } from "./organization-skills-live.ts";

/** 真浏览器连接同一 BFF、Keycloak、OpenBao、Agent 与隔离供应商；不拦截业务请求。 */
export async function verifySkillManagementBrowser({ baseURL, identity, modelReference, betaModelReference, requests }) {
  const { chromium } = await import(process.env.ORBIT_PLAYWRIGHT_MODULE || "playwright");
  const browser = await chromium.launch({ headless: true, ...(process.env.ORBIT_BROWSER_EXECUTABLE ? { executablePath: process.env.ORBIT_BROWSER_EXECUTABLE } : {}) });
  const failures = [], apiRequests = [];
  let alice;
  try {
    await identity.setRoles("alice", ["editor"]);
    await identity.addMembership("alice", "beta", ["viewer"]);
    await identity.setRoles("bob", ["publisher"]);
    const login = async (username, organization = "alpha") => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1360, height: 1100 } });
      context.on("request", request => { if (request.url().startsWith(`${baseURL}/api/`)) apiRequests.push({ username, method: request.method(), path: new URL(request.url()).pathname }); });
      const page = await context.newPage(); page.setDefaultTimeout(15_000); page.on("pageerror", error => failures.push(error.message));
      await page.goto(`${baseURL}/studio`); await page.getByRole("link", { name: "登录", exact: true }).click();
      const credentials = identity.browserCredentials(username);
      await page.locator('input[name="username"]').fill(credentials.username);
      const password = page.locator('input[name="password"]');
      if (!(await password.isVisible())) await page.locator('button[type="submit"], input[type="submit"]').first().click();
      await password.fill(credentials.password);
      await page.locator('button[type="submit"], input[type="submit"]').first().click();
      await page.waitForURL(`${baseURL}/studio`); await select(page, "当前组织", organization);
      return { context, page };
    };
    const select = async (page, label, option) => {
      await page.getByRole("button", { name: label, exact: true }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    const expectCenteredButton = async button => {
      const { display, horizontal, vertical, offsetX, offsetY } = await button.evaluate(element => {
        const style = getComputedStyle(element);
        const range = document.createRange();
        range.selectNodeContents(element);
        const text = range.getBoundingClientRect();
        const bounds = element.getBoundingClientRect();
        return { display: style.display, horizontal: style.justifyContent, vertical: style.alignItems,
          offsetX: Math.abs(text.left + text.width / 2 - bounds.left - bounds.width / 2),
          offsetY: Math.abs(text.top + text.height / 2 - bounds.top - bounds.height / 2) };
      });
      expect(["flex", "inline-flex"]).toContain(display);
      expect(horizontal).toBe("center");
      expect(vertical).toBe("center");
      expect(offsetX).toBeLessThanOrEqual(2);
      expect(offsetY).toBeLessThanOrEqual(2);
    };
    const expectNoHorizontalScroll = async page => {
      for (const scope of ["html", ".tenant-studio"]) {
        const { clientWidth, scrollWidth, scrollLeft } = await page.locator(scope).evaluate(root => ({
          clientWidth: root.clientWidth, scrollWidth: root.scrollWidth, scrollLeft: root.scrollLeft,
        }));
        expect(scrollWidth, scope).toBeLessThanOrEqual(clientWidth + 1);
        expect(scrollLeft, scope).toBe(0);
      }
    };
    const enterSkills = async page => { await page.getByRole("navigation", { name: "组织工作台" }).getByRole("button", { name: "技能管理", exact: true }).click(); await page.getByRole("heading", { name: "技能管理", exact: true }).waitFor(); };
    alice = await login("alice"); await enterSkills(alice.page);
    const makePackage = (version, marker) => {
      const pkg = organizationSkillFixture(version, marker);
      const definition = pkg.files.find(file => file.path === "SKILL.md");
      definition.content = `\uFEFF${definition.content.replace("name: writing-guide", "name: browser-guide")
        .replace("description: Organization writing guide", "description: >-\n  Organization writing\n  guide").replaceAll("\n", "\r\n")}`;
      pkg.files.find(file => file.path === "skill.json").content = JSON.stringify({ id: "browser-guide", name: "Browser guide", version });
      return pkg;
    };
    const upload = async (version, marker) => {
      const content = JSON.stringify(makePackage(version, marker));
      await alice.page.getByLabel("选择技能包 JSON").setInputFiles({ name: "browser-guide.json", mimeType: "application/json", buffer: Buffer.from(content) });
      const response = alice.page.waitForResponse(response => new URL(response.url()).pathname === "/api/organization-skills" && response.request().method() === "POST");
      await alice.page.getByRole("button", { name: "上传已预览的版本" }).click();
      const uploaded = await response; expect(uploaded.status(), await uploaded.text()).toBe(201);
      await alice.page.getByRole("heading", { name: `Browser guide ${version}`, exact: true }).waitFor();
      return (await uploaded.json()).data;
    };
    const marker = 'M4_BROWSER_FIXED_GUIDE <script>globalThis.__skillExecuted=true</script>';
    const uploadZip = async (page, buffer) => {
      await page.getByRole("button", { name: "导入技能 ZIP", exact: true }).click();
      const editor = page.getByRole("form", { name: "导入技能 ZIP" });
      await editor.getByLabel("选择技能 ZIP").setInputFiles({ name: "browser-guide.zip", mimeType: "application/zip", buffer });
      await editor.getByText("Organization writing guide", { exact: true }).waitFor();
      await editor.getByText("browser-guide.zip", { exact: true }).waitFor();
      await editor.getByText("references/notes.txt", { exact: true }).click();
      await editor.getByText("Use concise explanations.", { exact: true }).waitFor();
      const [response] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === "/api/organization-skills" && response.request().method() === "POST"),
        editor.getByRole("button", { name: "保存到组织" }).click(),
      ]);
      expect(response.status(), await response.text()).toBe(201);
      await editor.waitFor({ state: "hidden" });
      return (await response.json()).data;
    };
    const initialZip = await writeSkillZip("browser-guide", makePackage("3.0.0", marker).files);
    const one = await uploadZip(alice.page, Buffer.from(await initialZip.arrayBuffer()));
    const [zipDownload] = await Promise.all([alice.page.waitForEvent("download"), alice.page.getByRole("button", { name: "下载技能 ZIP", exact: true }).click()]);
    expect(zipDownload.suggestedFilename()).toBe("browser-guide-3.0.0.zip");
    const zip = await readFile(await zipDownload.path());
    expect(await uploadZip(alice.page, zip)).toMatchObject({ reference: one.reference, packageSha256: one.packageSha256 });
    const newSkill = alice.page.getByRole("button", { name: "新建 Skill", exact: true });
    await expectCenteredButton(newSkill);
    await newSkill.click();
    const create = alice.page.getByRole("form", { name: "新建 Skill", exact: true });
    await create.getByLabel("技能 ID").fill("support-checklist");
    await create.getByLabel("显示名称").fill("Support checklist");
    await create.getByLabel("版本", { exact: true }).fill("1.1.0");
    await create.getByLabel("何时使用").fill("Answer support questions.");
    await create.getByLabel("Skill 说明").fill("Ask one question before suggesting a solution.");
    const supportNotes = `Use the support handbook.\n${"术语".repeat(600)}`;
    await create.getByLabel("参考文本（可选）").fill(supportNotes);
    await expectCenteredButton(create.getByRole("button", { name: "保存组织草稿" }));
    const [createdSkillResponse] = await Promise.all([
      alice.page.waitForResponse(response => new URL(response.url()).pathname === "/api/organization-skills" && response.request().method() === "POST"),
      create.getByRole("button", { name: "保存组织草稿" }).click(),
    ]);
    expect(createdSkillResponse.status(), await createdSkillResponse.text()).toBe(201);
    const createdSkill = (await createdSkillResponse.json()).data;
    expect(createdSkill).toMatchObject({ scope: "organization", skillId: "support-checklist", version: "1.1.0", published: false });
    await create.waitFor({ state: "hidden" });
    const createdDetail = alice.page.getByRole("region", { name: "技能详情" });
    await createdDetail.getByRole("heading", { name: "Support checklist 1.1.0", exact: true }).waitFor();
    await createdDetail.getByText(/Ask one question before suggesting a solution/).waitFor();
    await createdDetail.getByRole("button", { name: "references/notes.txt", exact: true }).click();
    await createdDetail.getByText(/Use the support handbook/).waitFor();
    await createdDetail.getByText("模型上下文占用", { exact: true }).waitFor();
    await createdDetail.getByText(/此版本单独绑定也会超过/).waitFor();
    expect(await createdDetail.getByRole("button", { name: "发布此版本", exact: true }).count()).toBe(0);

    await verifyOrganizationSkillDraftBrowser({ baseURL, alice, enterSkills, upload, expectCenteredButton, expectNoHorizontalScroll });
    await alice.page.getByRole("button", { name: /Browser guide.*3.0.0/ }).click();
    const exportSkill = async (page, filename) => {
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "下载技能包 JSON", exact: true }).click()]);
      expect(download.suggestedFilename()).toBe(filename);
      return JSON.parse(await readFile(await download.path(), "utf8"));
    };
    const downloaded = await exportSkill(alice.page, "browser-guide-3.0.0.json");
    expect(downloaded.files).toHaveLength(3);
    expect(downloaded.files).toEqual(expect.arrayContaining(makePackage("3.0.0", marker).files));
    await alice.page.getByLabel("选择技能包 JSON").setInputFiles({ name: "browser-guide-3.0.0.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(downloaded)) });
    await alice.page.getByRole("button", { name: "上传已预览的版本" }).waitFor();
    expect(await alice.page.evaluate(() => globalThis.__skillExecuted)).toBeUndefined();
    expect(await alice.page.getByRole("button", { name: "发布此版本" }).count()).toBe(0);
    const bob = await login("bob"); await enterSkills(bob.page);
    expect(await bob.page.getByLabel("选择技能包 JSON").count()).toBe(0);
    expect(await bob.page.getByRole("button", { name: "新建 Skill", exact: true }).count()).toBe(0);
    await bob.page.getByRole("button", { name: /Support checklist.*1.1.0/ }).click();
    const bobDetail = bob.page.getByRole("region", { name: "技能详情" });
    await bobDetail.getByText(/可用 · 未发布/).waitFor();
    const [createdPublished] = await Promise.all([
      bob.page.waitForResponse(response => new URL(response.url()).pathname === `/api/organization-skills/${encodeURIComponent(createdSkill.reference)}/publish`),
      bobDetail.getByRole("button", { name: "发布此版本", exact: true }).click(),
    ]);
    expect(createdPublished.status(), await createdPublished.text()).toBe(200);
    await bobDetail.getByText(/可用 · 已发布/).waitFor();
    await bob.page.getByRole("button", { name: /Browser guide.*3.0.0/ }).click();
    await bob.page.getByRole("button", { name: "发布此版本" }).click();
    await bob.page.getByRole("region", { name: "技能详情" }).getByText(/可用 · 已发布/).waitFor();
    const two = await upload("4.0.0", "M4_BROWSER_NEW_VERSION");
    await select(alice.page, "对比基准", "3.0.0 · 可用");
    await alice.page.getByText("M4_BROWSER_NEW_VERSION", { exact: false }).first().waitFor();
    await alice.page.getByRole("heading", { name: "基准", exact: true }).first().waitFor();
    expect(await alice.page.getByText(marker, { exact: false }).count()).toBeGreaterThan(0);
    await bob.page.getByRole("button", { name: "刷新技能列表" }).click();
    await bob.page.getByRole("button", { name: /Browser guide.*4.0.0/ }).click();
    bob.page.on("dialog", dialog => dialog.accept());
    await bob.page.getByRole("button", { name: "撤回", exact: true }).click();
    await bob.page.getByRole("region", { name: "技能详情" }).getByText(/已撤回 · 未发布/).waitFor();
    await bob.page.getByRole("button", { name: "回收正文", exact: true }).click();
    await bob.page.getByText("正文已回收，版本身份与哈希保留。", { exact: true }).waitFor();
    expect(await bob.page.getByRole("button", { name: "下载技能包 JSON", exact: true }).count()).toBe(0);
    const [reclaimed] = await Promise.all([
      alice.page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/package")),
      alice.page.getByRole("button", { name: "下载技能包 JSON", exact: true }).click(),
    ]);
    expect(reclaimed.status()).toBe(410);
    await alice.page.getByRole("region", { name: "技能详情" }).getByRole("alert").getByText(/正文已回收/).waitFor();
    await alice.page.getByRole("button", { name: "刷新技能列表" }).click();
    await alice.page.getByRole("button", { name: /Browser guide.*3.0.0/ }).click();
    await alice.page.getByRole("button", { name: "用于 Agent", exact: true }).click();
    const bindingPrompt = alice.page.getByRole("region", { name: "选择使用技能的 Agent" });
    await bindingPrompt.getByText("Browser guide · 3.0.0", { exact: true }).waitFor();
    expect(await alice.page.getByRole("button", { name: "保存 Agent 草稿" }).count()).toBe(0);
    await alice.page.getByRole("button", { name: "新建 Agent", exact: true }).click();
    await alice.page.getByLabel("Agent 名称", { exact: true }).fill("Browser fixed agent");
    await alice.page.getByLabel("Agent 职责", { exact: true }).fill("Use the fixed instruction-only guide.");
    await alice.page.getByRole("button", { name: "模型连接", exact: true }).click();
    await alice.page.getByRole("option", { name: /组织模型 · 修订/ }).click();
    await alice.page.getByRole("button", { name: "加入 Browser guide · 3.0.0" }).click();
    const saveDraft = alice.page.getByRole("button", { name: "保存 Agent 草稿" });
    const budget = alice.page.getByRole("region", { name: "绑定容量" });
    const smallDetails = await (await alice.page.request.get(`${baseURL}/api/organization-skills/${encodeURIComponent(one.reference)}`)).json();
    const selectedBytes = `${smallDetails.data.contextBytes.toLocaleString("zh-CN")} / 3,500 字节`;
    await budget.getByText(selectedBytes, { exact: true }).waitFor();
    await select(alice.page, "绑定技能来源", "平台公共");
    await budget.getByText(selectedBytes, { exact: true }).waitFor();
    await select(alice.page, "绑定技能来源", "组织私有");
    await alice.page.getByRole("checkbox", { name: "Support checklist · 1.1.0", exact: true }).click();
    await budget.getByRole("alert").getByText(/技能上下文超过/).waitFor();
    expect(await saveDraft.isDisabled()).toBe(true);
    await alice.page.getByRole("checkbox", { name: "Support checklist · 1.1.0", exact: true }).click();
    await alice.page.getByLabel("Agent 职责", { exact: true }).fill("说明".repeat(1_000));
    await budget.getByRole("alert").getByText(/Agent 职责和技能合计超过/).waitFor();
    expect(await saveDraft.isDisabled()).toBe(true);
    await alice.page.getByLabel("Agent 职责", { exact: true }).fill("Use the fixed instruction-only guide.");
    await expect.poll(() => saveDraft.isEnabled()).toBe(true);
    expect(apiRequests.filter(item => item.username === "alice" && item.method === "POST" && item.path === "/api/organization-agents")).toEqual([]);
    const save = alice.page.waitForResponse(response => new URL(response.url()).pathname === "/api/organization-agents" && response.request().method() === "POST");
    await alice.page.getByRole("button", { name: "保存 Agent 草稿" }).click();
    const saved = await save; expect(saved.status(), await saved.text()).toBe(201);
    const profile = (await saved.json()).data; expect(profile.skills[0].packageSha256).toBe(one.packageSha256);
    expect(profile.configuration.modelId).toBe(modelReference);
    await bob.page.getByRole("button", { name: "Agent 配置", exact: true }).click();
    await bob.page.getByRole("button", { name: /Browser fixed agent/ }).click();
    expect(await bob.page.getByLabel("模型连接", { exact: true }).count()).toBe(0);
    await bob.page.getByRole("button", { name: "发布 Agent 版本" }).click();
    await bob.page.getByText(/发布 v1 ·/).waitFor();
    expect(apiRequests.filter(item => item.username === "bob" && item.path.startsWith("/api/organization-model-connections"))).toEqual([]);
    await alice.page.getByRole("button", { name: "刷新 Agent 列表" }).click();
    await select(alice.page, "验证发布版本", "v1");
    await alice.page.getByLabel("验证消息").fill("Validate the fixed guide.");
    await alice.page.getByRole("button", { name: "发送验证消息", exact: true }).click();
    await alice.page.getByText("运行状态：succeeded", { exact: true }).waitFor();
    expect(JSON.stringify(requests.at(-1).body)).toContain("M4_BROWSER_FIXED_GUIDE");
    expect(JSON.stringify(requests.at(-1).body)).not.toContain("M4_BROWSER_NEW_VERSION");
    await alice.page.getByRole("button", { name: "删除验证会话", exact: true }).click();
    await alice.page.getByText("验证会话已删除，Memory 将按保留策略清理。", { exact: true }).waitFor();
    await enterSkills(alice.page);
    const directorySearch = alice.page.getByLabel("搜索技能", { exact: true });
    await directorySearch.fill("missing guide");
    await alice.page.getByRole("button", { name: "搜索", exact: true }).click();
    await alice.page.getByText("没有符合条件的技能版本。", { exact: true }).waitFor();
    await directorySearch.fill("BROWSER-GUIDE");
    await alice.page.getByRole("button", { name: "搜索", exact: true }).click();
    await select(alice.page, "版本状态", "已发布可用");
    const family = alice.page.getByRole("region", { name: "技能 browser-guide" });
    await family.getByRole("button", { name: /Browser guide.*3.0.0/ }).click();
    expect(await family.getByRole("button", { name: /Browser guide.*4.0.0/ }).count()).toBe(0);
    await expectNoHorizontalScroll(alice.page);
    await alice.page.getByRole("button", { name: "派生新版本", exact: true }).click();
    const derive = alice.page.getByRole("form", { name: "派生新版本" });
    await derive.getByLabel("版本", { exact: true }).fill("3.0.0");
    await derive.getByRole("button", { name: "保存新版本草稿" }).click();
    await derive.getByRole("alert").getByText("请输入与来源不同的版本号。", { exact: true }).waitFor();
    await derive.getByLabel("版本", { exact: true }).fill("5.0.0");
    const sourceMarkdown = await derive.getByLabel("编辑 SKILL.md").inputValue();
    await derive.getByLabel("编辑 SKILL.md").fill(sourceMarkdown.replace(marker, "ORBIT_BROWSER_UPGRADED_SKILL"));
    const [derived] = await Promise.all([
      alice.page.waitForResponse(response => new URL(response.url()).pathname === "/api/organization-skills" && response.request().method() === "POST"),
      derive.getByRole("button", { name: "保存新版本草稿" }).click(),
    ]);
    expect(derived.status(), await derived.text()).toBe(201);
    const three = (await derived.json()).data;
    expect(three).toMatchObject({ skillId: one.skillId, version: "5.0.0", published: false });
    expect(three.packageSha256).not.toBe(one.packageSha256);
    await alice.page.getByRole("heading", { name: "Browser guide 5.0.0", exact: true }).waitFor();
    await select(alice.page, "对比基准", "3.0.0 · 可用");
    const markdownDiff = alice.page.getByLabel("修改 · SKILL.md", { exact: true });
    await markdownDiff.getByRole("heading", { name: "基准", exact: true }).waitFor();
    await markdownDiff.evaluate(element => element.scrollIntoView({ block: "nearest", inline: "nearest" }));
    await expectNoHorizontalScroll(alice.page);
    await enterSkills(bob.page);
    await bob.page.getByRole("button", { name: /Browser guide.*5.0.0/ }).click();
    await bob.page.getByRole("button", { name: "发布此版本" }).click();
    await bob.page.getByRole("region", { name: "技能详情" }).getByText(/可用 · 已发布/).waitFor();
    await alice.page.getByRole("button", { name: "刷新技能列表" }).click();
    await alice.page.getByRole("button", { name: "用于 Agent", exact: true }).click();
    await alice.page.getByRole("button", { name: /Browser fixed agent/ }).click();
    await alice.page.getByRole("button", { name: "替换为 Browser guide · 5.0.0" }).click();
    const [upgrade] = await Promise.all([
      alice.page.waitForResponse(response => new URL(response.url()).pathname === `/api/organization-agents/${profile.id}` && response.request().method() === "PUT"),
      alice.page.getByRole("button", { name: "保存 Agent 草稿" }).click(),
    ]);
    expect(upgrade.status(), await upgrade.text()).toBe(200);
    expect((await upgrade.json()).data.skills).toEqual([expect.objectContaining({ skillId: three.reference, packageSha256: three.packageSha256 })]);
    await bob.page.getByRole("button", { name: "Agent 配置", exact: true }).click();
    await bob.page.getByRole("button", { name: /Browser fixed agent/ }).click();
    await bob.page.getByRole("button", { name: "发布 Agent 版本" }).click();
    await bob.page.getByText(/发布 v2 ·/).waitFor();
    await alice.page.getByRole("button", { name: "刷新 Agent 列表" }).click();
    await select(alice.page, "验证发布版本", "v2");
    await alice.page.getByLabel("验证消息").fill("Validate the upgraded guide.");
    await alice.page.getByRole("button", { name: "发送验证消息", exact: true }).click();
    await alice.page.getByText("运行状态：succeeded", { exact: true }).waitFor();
    expect(JSON.stringify(requests.at(-1).body)).toContain("ORBIT_BROWSER_UPGRADED_SKILL");
    await alice.page.getByRole("button", { name: "删除验证会话", exact: true }).click();
    await alice.page.getByText("验证会话已删除，Memory 将按保留策略清理。", { exact: true }).waitFor();
    await select(alice.page, "验证发布版本", "v1");
    await alice.page.getByLabel("验证消息").fill("Validate the historical guide after the upgrade.");
    await alice.page.getByRole("button", { name: "发送验证消息", exact: true }).click();
    await alice.page.getByText("运行状态：succeeded", { exact: true }).waitFor();
    expect(JSON.stringify(requests.at(-1).body)).toContain("M4_BROWSER_FIXED_GUIDE");
    await alice.page.getByRole("button", { name: "删除验证会话", exact: true }).click();
    await alice.page.getByText("验证会话已删除，Memory 将按保留策略清理。", { exact: true }).waitFor();
    await enterSkills(bob.page); await bob.page.getByRole("button", { name: /Browser guide.*3.0.0/ }).click();
    const stale = await bob.context.newPage(); stale.setDefaultTimeout(15_000); stale.on("pageerror", error => failures.push(error.message));
    await stale.goto(`${baseURL}/studio`); await enterSkills(stale); await stale.getByRole("button", { name: /Browser guide.*3.0.0/ }).click();
    await stale.getByRole("region", { name: "技能详情" }).getByText(/可用 · 已发布/).waitFor();
    await bob.page.getByRole("button", { name: "停用", exact: true }).click(); await bob.page.getByRole("region", { name: "技能详情" }).getByText(/已停用 · 已发布/).waitFor();
    stale.on("dialog", dialog => dialog.accept());
    const conflict = stale.waitForResponse(response => new URL(response.url()).pathname.endsWith("/lifecycle/withdraw"));
    await stale.getByRole("button", { name: "撤回", exact: true }).click(); expect((await conflict).status()).toBe(409);
    await stale.getByRole("alert").waitFor(); await stale.getByRole("region", { name: "技能详情" }).getByText(/已停用 · 已发布/).waitFor();
    expect(await bob.page.getByRole("button", { name: "回收正文", exact: true }).isDisabled()).toBe(true);
    await bob.page.getByRole("button", { name: "恢复", exact: true }).click();
    await bob.page.getByRole("region", { name: "技能详情" }).getByText(/可用 · 已发布/).waitFor();
    await select(bob.page, "技能来源", "平台公共");
    await expect.poll(() => bob.page.getByRole("heading", { name: /Writing guide 1.0.0/ }).count()).toBe(1);
    expect(await bob.page.getByRole("button", { name: "停用", exact: true }).count()).toBe(0);
    expect((await exportSkill(bob.page, "writing-guide-1.0.0.json")).files.map(file => file.path)).toContain("SKILL.md");
    await enterSkills(alice.page); await alice.page.getByRole("button", { name: /Browser guide.*3.0.0/ }).click();
    await alice.page.getByText(/Agent 草稿 0 个 · 历史发布版本 1 个/).waitFor();
    if (process.env.ORBIT_SKILL_BROWSER_SCREENSHOT) await alice.page.screenshot({ path: process.env.ORBIT_SKILL_BROWSER_SCREENSHOT.replace(/\.png$/, "-desktop.png"), fullPage: true });
    await alice.page.setViewportSize({ width: 390, height: 844 });
    await expectCenteredButton(newSkill);
    await expectNoHorizontalScroll(alice.page);
    if (process.env.ORBIT_SKILL_BROWSER_SCREENSHOT) await alice.page.screenshot({ path: process.env.ORBIT_SKILL_BROWSER_SCREENSHOT, fullPage: true });
    await alice.page.getByRole("region", { name: "技能详情" }).scrollIntoViewIfNeeded();
    await expectNoHorizontalScroll(alice.page);
    if (process.env.ORBIT_SKILL_BROWSER_SCREENSHOT) await alice.page.screenshot({ path: process.env.ORBIT_SKILL_BROWSER_SCREENSHOT.replace(/\.png$/, "-detail.png"), fullPage: true });
    const other = await alice.context.newPage(); await other.goto(`${baseURL}/studio`);
    await other.getByRole("button", { name: "Agent 配置", exact: true }).click(); await other.getByRole("button", { name: /Browser fixed agent/ }).waitFor();
    const alphaSession = await (await alice.page.request.get(`${baseURL}/api/auth/session`)).json();
    await select(alice.page, "当前组织", "beta");
    await other.getByRole("button", { name: "当前组织", exact: true }).getByText("beta", { exact: true }).waitFor();
    await enterSkills(alice.page);
    await alice.page.getByLabel("搜索技能", { exact: true }).fill("browser-guide");
    await alice.page.getByRole("button", { name: "搜索", exact: true }).click();
    await alice.page.getByText("没有符合条件的技能版本。", { exact: true }).waitFor();
    expect(await alice.page.getByText(/M4_BROWSER_FIXED_GUIDE/).count()).toBe(0);
    expect(await other.getByRole("button", { name: /Browser fixed agent/ }).count()).toBe(0);
    const staleRead = await other.request.get(`${baseURL}/api/organization-skills`, {
      headers: { "X-Orbit-Organization-Context": browserOrganizationContext(alphaSession) },
    });
    expect(staleRead.status()).toBe(409);
    expect((await staleRead.json()).error.code).toBe("ORGANIZATION_CONTEXT_CHANGED");

    const beta = await login("mallory", "beta");
    await enterSkills(beta.page);
    const alphaPackageURL = `${baseURL}/api/organization-skills/${encodeURIComponent(one.reference)}/package`;
    expect((await beta.page.request.get(alphaPackageURL)).status()).toBe(404);
    const foreignBinding = await beta.page.request.post(`${baseURL}/api/organization-agents`, { headers: { Origin: baseURL }, data: {
      name: "Cross-organization reference check", instructions: "Explain the provided material.", modelReference: betaModelReference, skillReferences: [one.reference],
    } });
    expect(foreignBinding.status()).toBe(404);
    expect((await foreignBinding.json()).error.code).toBe("SKILL_NOT_FOUND");
    const imported = await uploadZip(beta.page, zip);
    expect(imported).toMatchObject({ skillId: one.skillId, version: one.version, packageSha256: one.packageSha256, published: false });
    expect(imported.reference).not.toBe(one.reference);
    const betaPackageURL = `${baseURL}/api/organization-skills/${encodeURIComponent(imported.reference)}/package`;
    expect((await bob.page.request.get(betaPackageURL)).status()).toBe(404);
    await alice.page.getByRole("button", { name: "刷新技能列表" }).click();
    await alice.page.getByRole("heading", { name: "Browser guide 3.0.0", exact: true }).waitFor();
    expect(await alice.page.getByRole("button", { name: "导入技能 ZIP", exact: true }).count()).toBe(0);
    expect(await newSkill.count()).toBe(0);
    expect(await alice.page.getByRole("button", { name: "发布此版本", exact: true }).count()).toBe(0);
    const viewerUpload = await alice.page.request.post(`${baseURL}/api/organization-skills`, { headers: { Origin: baseURL }, data: downloaded });
    expect(viewerUpload.status()).toBe(403);
    await beta.page.getByRole("button", { name: "发布此版本", exact: true }).click();
    await beta.page.getByRole("region", { name: "技能详情" }).getByText(/可用 · 已发布/).waitFor();

    await select(bob.page, "技能来源", "组织私有");
    await select(bob.page, "版本状态", "已发布可用");
    const original = bob.page.getByRole("button", { name: /Browser guide.*3.0.0/ });
    await original.click();
    const [withdrawn] = await Promise.all([
      bob.page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/lifecycle/withdraw")),
      bob.page.getByRole("button", { name: "撤回", exact: true }).click(),
    ]);
    expect(withdrawn.status(), await withdrawn.text()).toBe(200);
    await original.waitFor({ state: "hidden" });
    await select(bob.page, "版本状态", "已撤回");
    await original.click();
    await bob.page.getByRole("region", { name: "技能详情" }).getByText(/已撤回 · 已发布/).waitFor();
    await beta.page.getByRole("button", { name: "刷新技能详情" }).click();
    await beta.page.getByRole("button", { name: "用于 Agent", exact: true }).click();
    await beta.page.getByRole("button", { name: "新建 Agent", exact: true }).click();
    await beta.page.getByLabel("Agent 名称", { exact: true }).fill("Beta portable agent");
    await beta.page.getByLabel("Agent 职责", { exact: true }).fill("Use the imported guide for this organization.");
    await beta.page.getByRole("button", { name: "模型连接", exact: true }).click();
    await beta.page.getByRole("option", { name: /组织模型 · 修订/ }).click();
    await beta.page.getByRole("button", { name: "加入 Browser guide · 3.0.0", exact: true }).click();
    const [betaAgent] = await Promise.all([
      beta.page.waitForResponse(response => new URL(response.url()).pathname === "/api/organization-agents" && response.request().method() === "POST"),
      beta.page.getByRole("button", { name: "保存 Agent 草稿", exact: true }).click(),
    ]);
    expect(betaAgent.status(), await betaAgent.text()).toBe(201);
    expect((await betaAgent.json()).data.skills).toEqual([expect.objectContaining({ skillId: imported.reference, packageSha256: imported.packageSha256 })]);
    await beta.page.getByRole("button", { name: "发布 Agent 版本", exact: true }).click();
    await select(beta.page, "验证发布版本", "v1");
    await beta.page.getByLabel("验证消息").fill("Use this organization's imported guide.");
    await beta.page.getByRole("button", { name: "发送验证消息", exact: true }).click();
    await beta.page.getByText("运行状态：succeeded", { exact: true }).waitFor();
    expect(JSON.stringify(requests.at(-1).body)).toContain("M4_BROWSER_FIXED_GUIDE");
    await beta.page.getByRole("button", { name: "删除验证会话", exact: true }).click();
    await beta.page.getByText("验证会话已删除，Memory 将按保留策略清理。", { exact: true }).waitFor();
    await identity.removeMembership("mallory");
    await identity.logout("mallory");
    await expect.poll(async () => (await beta.page.request.get(betaPackageURL)).status(), { timeout: 10_000 }).toBe(401);
    expect((await alice.page.request.get(betaPackageURL)).status()).toBe(200);
    await select(alice.page, "当前组织", "alpha");
    await alice.page.getByRole("button", { name: "Agent 配置", exact: true }).click();
    await alice.page.getByRole("button", { name: /Browser fixed agent/ }).click();
    await select(alice.page, "验证发布版本", "v1");
    await alice.page.getByLabel("验证消息").fill("Check the withdrawn fixed guide.");
    const upstreamCount = requests.length;
    const [blocked] = await Promise.all([
      alice.page.waitForResponse(response => new URL(response.url()).pathname === "/api/organization-sessions" && response.request().method() === "POST"),
      alice.page.getByRole("button", { name: "发送验证消息", exact: true }).click(),
    ]);
    expect(blocked.status()).toBe(409);
    expect((await blocked.json()).error.code).toBe("SKILL_UNAVAILABLE_FOR_USE");
    expect(requests).toHaveLength(upstreamCount);
    expect(failures).toEqual([]);
    console.info("M4 browser: organization authoring, ZIP exchange, directory, version pinning, runtime, mobile layout and organization transfer passed", { references: [one.reference, two.reference, three.reference, imported.reference] });
  } catch (error) {
    if (alice && !alice.page.isClosed()) console.error("M4 browser failure:", (await alice.page.locator("body").innerText()).slice(0, 1800));
    throw error;
  } finally { await browser.close(); }
}
