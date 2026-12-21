import { randomUUID } from "node:crypto";
import type { AgentSpace, AgentSpaceDetail, AgentSpaceFile, WorkbenchSessionView } from "@orbit/runtime-contracts";
import { expect, it } from "vitest";
import { fixture, login } from "../helpers/saas-identity-fixture.js";

async function data<T>(response: Response, status = 200): Promise<T> {
  expect(response.status, await response.clone().text()).toBe(status);
  return (await response.json()).data;
}

async function publish(owner: (path: string, method?: string, body?: unknown) => Promise<Response>) {
  const model = await data<{ reference: string }>(await owner("/organization-model-connections", "POST", {
    name: "模型", provider: "openai", modelId: "fixture", apiKey: "isolated-fixture-key",
  }), 201);
  const agent = await data<{ id: string; revision: number }>(await owner("/organization-agents", "POST", {
    name: "销售 Agent", instructions: "汇总 CSV", modelReference: model.reference,
  }), 201);
  const { id: versionId } = await data<{ id: string }>(await owner(`/organization-agents/${agent.id}/versions`, "POST", { expectedRevision: agent.revision }), 201);
  return { model, versionId };
}

it("隔离个人主会话，并让受邀 Runner 通过空间所有者的固定版本运行 CSV", async () => {
  const { baseURL, issuer, state, executions } = await fixture("restricted");
  const auth = async (subject: string, variant = "personal") => {
    state.subject = subject;
    state.variant = variant;
    const { jar, callback } = await login(baseURL, issuer);
    expect(callback.status).toBe(302);
    return (path: string, method = "GET", body?: unknown) => fetch(baseURL + "/api" + path, {
      method, headers: { Cookie: jar.header(), Origin: baseURL, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
  const owner = await auth("owner");
  const member = await auth("member");
  const outsider = await auth("outsider");
  const organization = await auth("organization", "valid");
  const sessions = "/personal-workbench/sessions";
  expect((await fetch(`${baseURL}/api${sessions}`)).status).toBe(401);
  expect((await organization(sessions)).status).toBe(403);
  expect((await owner("/workbench/sessions")).status).toBe(403);
  expect((await owner("/personal-workbench/sessions", "POST", { modelId: "space-csv", subject: "member" })).status).toBe(400);
  const space = await data<AgentSpace>(await owner("/agent-spaces", "POST", { name: "销售" }));
  const spacePath = `/agent-spaces/${space.id}`;
  const { model, versionId } = await publish(owner);
  await data(await owner(`${spacePath}/agents`, "POST", { versionId }));
  const file = await data<AgentSpaceFile>(await owner(`${spacePath}/files`, "POST", { name: "sales.csv", csv: "region,total\nEast,10\n" }));
  const personal = await data<WorkbenchSessionView>(await owner(sessions, "POST", { modelId: model.reference, title: "私有主会话" }), 201);
  const personalPath = `${sessions}/${personal.id}`;
  expect((await member(personalPath)).status).toBe(404);
  expect((await member(`${personalPath}/events`)).status).toBe(404);
  expect((await outsider(sessions, "POST", { workspaceId: space.id, modelId: "space-csv" })).status).toBe(404);
  expect((await outsider(sessions, "POST", { modelId: model.reference })).status).toBe(404);
  const moved = await data<WorkbenchSessionView>(await owner(`${personalPath}/workspace`, "PATCH", { workspaceId: space.id, revision: personal.revision }));
  expect(moved).toMatchObject({ id: personal.id, workspaceId: space.id });

  for (const role of ["viewer", "editor", "runner"]) {
    await data(await owner(`${spacePath}/members`, "POST", { subject: "member", role }));
    const chat = await data<WorkbenchSessionView>(await member(sessions, "POST", { workspaceId: space.id, modelId: "space-csv" }), 201);
    const path = `${sessions}/${chat.id}`;
    const input = { message: "汇总 CSV", turnId: randomUUID(), revision: chat.revision, spaceRun: { versionId, inputIds: [file.id] } };
    expect((await owner(path)).status).toBe(404);
    expect((await owner(`${path}/history`)).status).toBe(404);
    expect((await owner(`${path}/messages`, "POST", input)).status).toBe(404);
    if (role !== "runner") {
      expect((await member(`${path}/messages`, "POST", input)).status).toBe(403);
      expect(executions).toHaveLength(0);
      continue;
    }
    for (const replayed of [false, true]) {
      expect(await data(await member(`${path}/messages`, "POST", input), 202)).toMatchObject({ replayed });
    }
    await expect.poll(async () => (await data<WorkbenchSessionView>(await member(path))).turns.at(-1)?.status).toBe("succeeded");
    const detail = await data<AgentSpaceDetail>(await owner(spacePath));
    const run = detail.runs[0];
    expect(run).toMatchObject({ subject: "member", status: "succeeded" });
    expect(run.sessionId).toBeNull();
    expect(executions).toHaveLength(1);
    expect(executions[0]).toMatchObject({ caller: "owner", command: { reference: model.reference } });
    expect(await (await member(`${spacePath}/files/${run.outputId}`)).text()).toContain("East,10");
    await data(await owner(`${spacePath}/members`, "POST", { subject: "member", role: null }));
    expect((await member(`${path}/messages`, "POST", { ...input, turnId: randomUUID() })).status).toBe(404);
    expect((await member(`${spacePath}/files/${run.outputId}`)).status).toBe(404);
    expect((await member(path)).status).toBe(200);
  }
}, 20_000);

it.skipIf(!process.env.ORBIT_BROWSER_EXECUTABLE)("Chrome：个人账号从窄屏空间对话下载报表，刷新后恢复私有历史", async () => {
  const { chromium } = await import("playwright");
  const { readFile } = await import("node:fs/promises");
  const browser = await chromium.launch({ executablePath: process.env.ORBIT_BROWSER_EXECUTABLE });
  try {
    const { baseURL, issuer, state, executions } = await fixture("restricted", true);
    state.variant = "personal";
    state.subject = "owner";
    const { jar, callback } = await login(baseURL, issuer);
    expect(callback.status).toBe(302);
    const owner = (path: string, method = "GET", body?: unknown) => fetch(`${baseURL}/api${path}`, {
      method, headers: { Cookie: jar.header(), Origin: baseURL, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const first = await data<AgentSpace>(await owner("/agent-spaces", "POST", { name: "销售浏览器空间" }));
    const second = await data<AgentSpace>(await owner("/agent-spaces", "POST", { name: "仓储浏览器空间" }));
    const { versionId } = await publish(owner);
    const spacePath = `/agent-spaces/${first.id}`;
    await data(await owner(`${spacePath}/agents`, "POST", { versionId }));
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(10_000);
    await page.goto(`${baseURL}/studio`);
    await page.getByRole("link", { name: "登录", exact: true }).click();
    await page.waitForURL(`${baseURL}/studio`);
    await page.getByRole("button", { name: /销售浏览器空间/ }).click();
    await page.getByRole("button", { name: "在空间中新建对话" }).click();
    const panel = page.getByRole("complementary", { name: first.name });
    const message = page.getByRole("textbox", { name: "消息", exact: true });
    await panel.getByLabel("上传文件", { exact: true }).setInputFiles({
      name: "browser.csv", mimeType: "text/csv", buffer: Buffer.from("region,sales\nEast,10\n"),
    });
    expect((await panel.boundingBox())!.x).toBeGreaterThan((await message.boundingBox())!.x);
    await page.getByRole("button", { name: "收起 Agent 空间" }).click();
    expect(await panel.isVisible()).toBe(false);
    await page.getByRole("button", { name: "展开 Agent 空间" }).click();
    await message.fill("从个人入口汇总");
    const accepted = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/messages"));
    await page.getByRole("button", { name: "运行任务" }).click();
    expect((await accepted).status()).toBe(202);
    await page.getByText(/报表已保存到 Agent 空间/).waitFor();
    const download = panel.getByRole("link", { name: "下载报表" });
    await download.waitFor();
    const [report] = await Promise.all([page.waitForEvent("download"), download.click()]);
    expect(await readFile((await report.path())!, "utf8")).toContain("East,10");
    const history = page.getByRole("region", { name: "会话消息" });
    await page.reload();
    await history.getByText("从个人入口汇总", { exact: true }).waitFor();
    expect(executions).toHaveLength(1);
    await page.getByLabel("工作区", { exact: true }).selectOption(second.id);
    await page.getByRole("complementary", { name: second.name }).waitFor();
    await history.getByText("从个人入口汇总", { exact: true }).waitFor();
    await page.getByRole("button", { name: "新聊天", exact: true }).click();
    expect(await history.getByText("从个人入口汇总", { exact: true }).count()).toBe(0);
  } finally { await browser.close(); }
}, 40_000);
