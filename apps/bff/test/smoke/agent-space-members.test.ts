import { randomUUID } from "node:crypto";
import type { AgentSpace, AgentSpaceDetail, AgentSpaceFile, AgentSpaceRun, AgentSpaceMember } from "@orbit/runtime-contracts";
import { expect, it } from "vitest";
import { fixture, login } from "../helpers/saas-identity-fixture.js";

it("validates personal space ownership and all member roles with the same signed sessions", async () => {
  const { baseURL, issuer, state, executions } = await fixture("restricted");
  const createSession = async (subject: string) => {
    state.subject = subject;
    const { jar, callback } = await login(baseURL, issuer);
    expect(callback.status).toBe(302);
    return (path: string, method = "GET", body?: unknown) => fetch(baseURL + "/api" + path, {
      method, headers: { Cookie: jar.header(), Origin: baseURL, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
  state.variant = "personal";
  const owner = await createSession("owner");
  const member = await createSession("member");
  const outsider = await createSession("outsider");
  state.variant = "valid";
  const organization = await createSession("organization-user");
  const data = async <T>(response: Response, status = 200): Promise<T> => {
    expect(response.status).toBe(status);
    return (await response.json()).data;
  };
  const publish = async (request: typeof owner, name: string) => {
    const model = await data<{ reference: string }>(await request("/organization-model-connections", "POST",
      { name, provider: "openai", modelId: "fixture", apiKey: "isolated-fixture-key" }), 201);
    const agent = await data<{ id: string; revision: number }>(await request("/organization-agents", "POST",
      { name, instructions: "汇总 CSV", modelReference: model.reference }), 201);
    const version = await data<{ id: string }>(await request("/organization-agents/" + agent.id + "/versions", "POST", { expectedRevision: agent.revision }), 201);
    return { ...agent, versionId: version.id };
  };

  const root = "/agent-spaces";
  expect((await fetch(baseURL + "/api" + root)).status).toBe(401);
  expect((await organization(root, "POST", { name: "组织空间" })).status).toBe(403);
  expect((await owner(root, "POST", { name: "伪造归属", owner: "member" })).status).toBe(400);
  const first = await data<AgentSpace>(await owner(root, "POST", { name: "销售" }));
  const second = await data<AgentSpace>(await owner(root, "POST", { name: "仓储" }));
  expect(first.role).toBe("owner");
  const space = root + "/" + first.id;
  const privateSpace = root + "/" + second.id;
  expect(await data<AgentSpace[]>(await member(root))).toEqual([]);
  expect((await member(space)).status).toBe(404);
  expect((await owner(space + "/members", "POST", { subject: "owner", role: "viewer" })).status).toBe(400);
  expect((await owner(space + "/members", "POST", { subject: "member", role: "owner" })).status).toBe(400);

  const sales = await publish(owner, "销售 Agent");
  const inventory = await publish(owner, "库存 Agent");
  const foreign = await publish(outsider, "其他人的 Agent");
  expect((await owner(space + "/agents", "POST", { versionId: sales.id })).status).toBe(404);
  expect((await owner(space + "/agents", "POST", { versionId: foreign.versionId })).status).toBe(404);
  for (const versionId of [sales.versionId, inventory.versionId]) {
    expect((await owner(space + "/agents", "POST", { versionId })).status).toBe(200);
  }
  expect((await owner(privateSpace + "/agents", "POST", { versionId: sales.versionId })).status).toBe(200);
  const file = await data<AgentSpaceFile>(await owner(space + "/files", "POST", { name: "sales.csv", csv: "region,total\nEast,10\n" }));
  const run = { versionId: sales.versionId, task: "生成销售报表", inputIds: [file.id], requestId: randomUUID() };

  for (const role of ["viewer", "editor", "runner"] as const) {
    expect(await data<AgentSpaceMember>(await owner(space + "/members", "POST", { subject: "member", role }))).toEqual({ subject: "member", role });
    expect(await data<AgentSpace[]>(await member(root))).toEqual([{ ...first, role }]);
    const detail = await data<AgentSpaceDetail>(await member(space));
    expect(detail).toMatchObject({ role, members: [] });
    expect(detail.agents.map(agent => agent.versionId)).toEqual(expect.arrayContaining([sales.versionId, inventory.versionId]));
    expect(detail.agents).toHaveLength(2);
    expect((await member(privateSpace)).status).toBe(404);
    expect((await member(space + "/files/" + file.id)).status).toBe(200);
    expect((await member(space + "/files", "POST", { name: role + ".csv", csv: "region,total\nEast,20\n" })).status).toBe(role === "editor" ? 200 : 403);
    expect((await member(space + "/agents", "POST", { versionId: sales.versionId })).status).toBe(403);
    expect((await member(space + "/agents/" + inventory.versionId, "DELETE", {})).status).toBe(403);
    expect((await member(space + "/members", "POST", { subject: "outsider", role: "runner" })).status).toBe(403);
    const started = await member(space + "/runs", "POST", run);
    if (role === "runner") expect(await data<AgentSpaceRun>(started)).toMatchObject({ subject: "member", id: run.requestId });
    else expect(started.status).toBe(403);
  }
  await expect.poll(async () => (await data<AgentSpaceDetail>(await owner(space))).runs.find(item => item.id === run.requestId)?.status)
    .toBe("succeeded");
  expect(executions).toHaveLength(1);
  expect((await owner(space + "/members", "POST", { subject: "member", role: "viewer" })).status).toBe(200);
  expect((await member(space + "/runs", "POST", run)).status).toBe(403);
  expect((await owner(space + "/members", "POST", { subject: "member", role: null })).status).toBe(200);
  expect(await data<AgentSpace[]>(await member(root))).toEqual([]);
  expect((await member(space)).status).toBe(404);
  expect((await member(space + "/files/" + file.id)).status).toBe(404);
  expect((await outsider(space)).status).toBe(404);
  expect((await owner(space + "/agents/" + sales.versionId, "DELETE", {})).status).toBe(200);
  expect((await data<AgentSpaceDetail>(await owner(space))).agents.map(agent => agent.versionId)).toEqual([inventory.versionId]);
  expect((await data<AgentSpaceDetail>(await owner(privateSpace))).agents.map(agent => agent.versionId)).toEqual([sales.versionId]);
}, 20_000);

it.skipIf(!process.env.ORBIT_BROWSER_EXECUTABLE)("refreshes a collaborator's open space after a role change or removal", async () => {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ executablePath: process.env.ORBIT_BROWSER_EXECUTABLE, headless: true });
  try {
    const { baseURL, state } = await fixture("restricted", true);
    state.variant = "personal";
    const open = async (subject: string) => {
      state.subject = subject;
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      page.setDefaultTimeout(8_000);
      await page.goto(baseURL + "/studio");
      await page.getByRole("link", { name: "登录", exact: true }).click();
      await page.waitForURL(baseURL + "/studio");
      await page.getByLabel("新空间名称").waitFor();
      return page;
    };
    const owner = await open("owner");
    const member = await open("member");
    await owner.getByLabel("新空间名称").fill("销售协作");
    await owner.getByRole("button", { name: "创建空间" }).click();
    await owner.getByRole("heading", { name: "销售协作" }).waitFor();
    await owner.getByLabel("账号 ID", { exact: true }).fill("member");
    await owner.getByLabel("角色", { exact: true }).selectOption("editor");
    await owner.getByRole("button", { name: "保存成员权限" }).click();
    await owner.getByRole("listitem").filter({ hasText: "member · editor" }).waitFor();

    await member.getByRole("button", { name: "刷新空间", exact: true }).click();
    await member.getByRole("heading", { name: "销售协作" }).waitFor();
    await member.getByLabel("上传 CSV").waitFor();
    expect(await member.getByRole("heading", { name: "协作者" }).count()).toBe(0);

    await owner.getByLabel("角色", { exact: true }).selectOption("viewer");
    await owner.getByRole("button", { name: "保存成员权限" }).click();
    await owner.getByRole("listitem").filter({ hasText: "member · viewer" }).waitFor();
    await member.getByRole("button", { name: "刷新", exact: true }).click();
    await member.getByLabel("上传 CSV").waitFor({ state: "hidden" });
    await member.getByRole("button", { name: /销售协作.*viewer/ }).waitFor();

    await owner.getByRole("button", { name: "移除", exact: true }).click();
    await owner.getByRole("listitem").filter({ hasText: "member · viewer" }).waitFor({ state: "hidden" });
    await member.getByRole("button", { name: "刷新", exact: true }).click();
    await member.getByRole("heading", { name: "销售协作" }).waitFor({ state: "hidden" });
    await member.getByRole("button", { name: /销售协作/ }).waitFor({ state: "hidden" });
    await member.getByRole("heading", { name: "创建一个空间" }).waitFor();
  } finally { await browser.close(); }
}, 35_000);
