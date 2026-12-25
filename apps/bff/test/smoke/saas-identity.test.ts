import { browserOrganizationContext } from "@orbit/runtime-contracts";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { generateKeyPair, SignJWT } from "jose";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { fixture, login } from "../helpers/saas-identity-fixture.js";

describe("SaaS identity and shared database boundary", () => {
  it("authenticates an account without a membership and limits it to its personal resources", async () => {
    const { baseURL, issuer, state } = await fixture("restricted");
    state.variant = "personal";
    const { jar, callback } = await login(baseURL, issuer);
    expect(callback.status).toBe(302);
    const headers = { Cookie: jar.header(), Origin: baseURL, "Content-Type": "application/json" };
    const session = await (await fetch(baseURL + "/api/auth/session", { headers })).json();
    expect(session).toMatchObject({ scope: "personal", organizations: [], permissions: expect.arrayContaining(["agent.edit", "model.manage"]) });
    expect((await fetch(baseURL + "/api/organization-agents", { headers })).status).toBe(200);
    expect((await fetch(baseURL + "/api/organization-model-connections", { headers })).status).toBe(200);
    expect((await fetch(baseURL + "/api/organization-skills", { headers })).status).toBe(403);
    expect((await fetch(baseURL + "/api/workflows", { headers })).status).toBe(403);

    state.subject = "user-2";
    const second = await login(baseURL, issuer);
    const secondHeaders = { ...headers, Cookie: second.jar.header() };
    const secondSession = await (await fetch(baseURL + "/api/auth/session", { headers: secondHeaders })).json();
    expect(secondSession.tenantId).not.toBe(session.tenantId);
    expect((await fetch(baseURL + "/api/auth/tenant", { method: "POST", headers: secondHeaders, body: JSON.stringify({ tenantId: session.tenantId }) })).status).toBe(403);
  }, 15_000);

  it("switches between personal and organization ownership without carrying permissions", async () => {
    const { baseURL, issuer, state } = await fixture("restricted");
    const { jar } = await login(baseURL, issuer);
    const headers = { Cookie: jar.header(), Origin: baseURL, "Content-Type": "application/json" };
    expect((await fetch(baseURL + "/api/organization-agents", { headers })).status).toBe(403);
    expect((await fetch(baseURL + "/api/auth/tenant", { method: "POST", headers, body: JSON.stringify({ scope: "personal" }) })).status).toBe(200);
    expect((await fetch(baseURL + "/api/organization-agents", { headers })).status).toBe(200);
    expect((await fetch(baseURL + "/api/auth/tenant", { method: "POST", headers, body: JSON.stringify({ tenantId: "org-b" }) })).status).toBe(200);
    expect((await fetch(baseURL + "/api/organization-agents", { headers })).status).toBe(403);
  }, 15_000);

  it("runs the personal space file, sharing and trash lifecycle through BFF", async () => {
    const { baseURL, issuer, state, executions, credentials } = await fixture("restricted");
    state.variant = "personal";
    const requestAs = (cookie: string) => async (path: string, method = "GET", body?: unknown) => fetch(baseURL + "/api" + path, {
      method, headers: { Cookie: cookie, Origin: baseURL, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const owner = requestAs((await login(baseURL, issuer)).jar.header());
    const data = async (response: Response, status = 200) => {
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(status); return result.data;
    };
    const key = "my-personal-test-key";
    const model = await data(await owner("/organization-model-connections", "POST", { name: "Own model", modelId: "fixture", provider: "openai", apiKey: key }), 201);
    expect(credentials).toEqual([key]);
    expect(JSON.stringify(model)).not.toContain(key);
    const agent = await data(await owner("/organization-agents", "POST", { name: "Sales", instructions: "Generate a sales report", modelReference: model.reference }), 201);
    const version = await data(await owner("/organization-agents/" + agent.id + "/versions", "POST", { expectedRevision: agent.revision }), 201);
    const a = "/agent-spaces/" + (await data(await owner("/agent-spaces", "POST", { name: "A" }))).id;
    const b = "/agent-spaces/" + (await data(await owner("/agent-spaces", "POST", { name: "B" }))).id;
    for (const space of [a, b]) await data(await owner(space + "/agents", "POST", { versionId: version.id }));
    const old = await data(await owner(a + "/files", "POST", { name: "old.csv", csv: "region,sales\nEast,10\n" }));
    const current = await data(await owner(a + "/files", "POST", { name: "new.csv", csv: "region,sales\nEast,20\n" }));
    expect((await owner(b + "/files/" + old.id)).status).toBe(404);
    expect((await owner(b + "/runs", "POST", { versionId: version.id, task: "汇总", inputIds: [old.id], requestId: randomUUID() })).status).toBe(404);

    state.subject = "collaborator";
    const guest = requestAs((await login(baseURL, issuer)).jar.header());
    expect((await guest(a)).status).toBe(404);
    expect(await data(await guest("/organization-model-connections"))).toMatchObject({ connections: [] });
    await data(await owner(a + "/members", "POST", { subject: state.subject, role: "viewer" }));
    expect((await guest(a + "/files/" + old.id)).status).toBe(200);
    expect((await guest(a + "/runs", "POST", { versionId: version.id, task: "汇总", inputIds: [old.id], requestId: randomUUID() })).status).toBe(403);
    await data(await owner(a + "/members", "POST", { subject: state.subject, role: "runner" }));
    const start = async (task: string, inputIds: string[]) => {
      const command = { versionId: version.id, task, inputIds, requestId: randomUUID() };
      const value = await data(await guest(a + "/runs", "POST", command));
      expect((await data(await guest(a + "/runs", "POST", command))).id).toBe(value.id);
      await expect.poll(async () => (await data(await guest(a))).runs.find((item: { id: string }) => item.id === value.id)?.status, { timeout: 4000 }).not.toBe("running");
      return (await data(await guest(a))).runs.find((item: { id: string }) => item.id === value.id);
    };
    const historical = await start("汇总", [old.id]);
    expect(historical.status).toBe("succeeded");
    const comparison = await start("环比", [current.id, historical.outputId]);
    expect(comparison).toMatchObject({ subject: "collaborator", status: "succeeded", versionId: version.id, inputIds: [current.id, historical.outputId] });
    expect(await (await guest(a + "/files/" + comparison.outputId)).text()).toContain("East,20,10,100.00");
    expect(executions[1]).toMatchObject({ caller: "user-1", command: { reference: model.reference } });
    expect(executions).toHaveLength(2);
    const deletion = await start("移除本期表", [current.id]);
    expect(deletion).toMatchObject({ status: "waiting", deleteId: current.id });
    expect((await guest(a + "/runs/" + deletion.id + "/decision", "POST", { approved: true })).status).toBe(403);
    await data(await owner(a + "/runs/" + deletion.id + "/decision", "POST", { approved: true }));
    expect((await guest(a + "/files/" + current.id)).status).toBe(404);
    await data(await owner(a + "/files/" + current.id + "/restore", "POST", {}));
    expect((await guest(a + "/files/" + current.id)).status).toBe(200);
    await data(await owner(a + "/members", "POST", { subject: state.subject, role: null }));
    expect((await guest(a + "/files/" + current.id)).status).toBe(404);
  }, 15_000);

  it.skipIf(!process.env.ORBIT_BROWSER_EXECUTABLE)("opens the built personal workspace and downloads the report in Chrome", async () => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ executablePath: process.env.ORBIT_BROWSER_EXECUTABLE, headless: true });
    try {
      const { baseURL, state } = await fixture("restricted", true);
      state.variant = "personal";
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
      page.setDefaultTimeout(8000);
      const failures: string[] = [];
      page.on("pageerror", error => failures.push(error.message));
      await page.goto(baseURL + "/studio");
      await page.getByRole("link", { name: "登录", exact: true }).click();
      await page.waitForURL(baseURL + "/studio");
      await page.getByRole("button", { name: "模型连接", exact: true }).click();
      await page.getByLabel("连接名称").fill("个人模型");
      await page.getByLabel("模型 ID").fill("fixture");
      await page.getByLabel("API Key").fill("isolated-browser-key");
      await page.getByRole("button", { name: "保存模型连接" }).click();
      await page.getByRole("button", { name: /个人模型/ }).waitFor();
      await page.getByRole("button", { name: "Agent 配置", exact: true }).click();
      await page.getByLabel("Agent 名称").fill("销售分析");
      await page.getByLabel("Agent 职责").fill("生成销售报表");
      await page.locator('button[aria-label="模型连接"]').click();
      await page.getByRole("option", { name: "个人模型 · 修订 1", exact: true }).click();
      await page.getByRole("button", { name: "保存 Agent 草稿" }).click();
      await page.getByRole("button", { name: "发布 Agent 版本" }).click();
      await page.getByText(/发布 v1/).waitFor();
      await page.getByRole("button", { name: "Agent 空间", exact: true }).click();
      await page.getByLabel("新空间名称").fill("销售空间");
      await page.getByRole("button", { name: "创建空间" }).click();
      await page.getByRole("heading", { name: "销售空间", exact: true }).waitFor();
      await page.getByLabel("加入发布版本").selectOption({ label: "销售分析 · v1" });
      await page.getByRole("button", { name: "加入空间" }).click();
      await expect.poll(() => page.getByLabel("上传 CSV").isEnabled()).toBe(true);
      await page.getByLabel("上传 CSV").setInputFiles({ name: "sales.csv", mimeType: "text/csv", buffer: Buffer.from("region,sales\nEast,10\n") });
      await page.getByLabel("本期 CSV").waitFor();
      await page.getByLabel("运行 Agent 版本").selectOption({ label: "销售分析 · v1" });
      await page.getByLabel("本期 CSV").selectOption({ label: "sales.csv" });
      await page.getByLabel("任务", { exact: true }).fill("汇总销售");
      await page.getByRole("button", { name: "运行", exact: true }).click();
      await page.getByText(/已完成 · 销售分析/).waitFor();
      const downloadPromise = page.waitForEvent("download", { timeout: 8_000 });
      await page.getByRole("link", { name: "下载" }).first().click();
      const report = await downloadPromise;
      expect(await readFile((await report.path())!, "utf8")).toContain("East,10");
      expect(await page.locator(".tenant-studio").evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(failures).toEqual([]);
    } finally { await browser.close(); }
  }, 30_000);

  it("权限只来自签名组织声明，切换组织不能沿用权限或通过请求提权", async () => {
    const { baseURL, issuer, state } = await fixture();
    state.organizationRoles = { "org-a": ["admin"], "org-b": ["viewer"] };
    const { jar, callback } = await login(baseURL, issuer);
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe(`${baseURL}/studio`);
    const headers = { Cookie: jar.header(), "x-orbit-roles": "admin", "x-orbit-tenant-context": "forged" };
    const publicConfig = await fetch(`${baseURL}/api/auth/config`);
    expect(publicConfig.status).toBe(200);
    expect(await publicConfig.json()).toEqual({ ok: true, mode: "saas", workflowAccess: "disabled" });
    expect(publicConfig.headers.get("cache-control")).toBe("no-store");
    expect(publicConfig.headers.get("access-control-allow-origin")).toBeNull();
    expect((await fetch(`${baseURL}/api/organization-skills`, { headers })).status).toBe(403);
    expect((await fetch(`${baseURL}/api/organization-skills`, { method: "POST", headers: { ...headers, Origin: baseURL, "Content-Type": "application/json" }, body: "{}" })).status).toBe(403);
    const session = await fetch(`${baseURL}/api/auth/session`, { headers });
    expect(await session.json()).toMatchObject({ issuer, tenantId: "org-a", roles: ["admin"], permissions: expect.arrayContaining(["workflow.approve", "workflow.publish"]) });
    const switched = await fetch(`${baseURL}/api/auth/tenant`, {
      method: "POST", headers: { ...headers, Origin: baseURL, "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId: "org-b", roles: ["admin"], permissions: ["workflow.approve"] }),
    });
    expect(switched.status).toBe(200);
    const oldContext = browserOrganizationContext({ issuer, user: { subject: "user-1" }, tenantId: "org-a" });
    const staleRequest = await fetch(`${baseURL}/api/auth/session`, { headers: { ...headers, "X-Orbit-Organization-Context": oldContext } });
    expect(staleRequest.status).toBe(409);
    expect(await staleRequest.json()).toMatchObject({ error: { code: "ORGANIZATION_CONTEXT_CHANGED" } });
    const foreignSubject = browserOrganizationContext({ issuer, user: { subject: "different-user" }, tenantId: "org-b" });
    expect((await fetch(`${baseURL}/api/auth/session`, { headers: { ...headers, "X-Orbit-Organization-Context": foreignSubject } })).status).toBe(409);
    expect(await switched.json()).toEqual({ ok: true, tenantId: "org-b", roles: ["viewer"], permissions: ["workflow.read", "session.read", "agent.read", "skill.read", "space.read"] });
    expect(await (await fetch(`${baseURL}/api/auth/session?roles=admin&tenantId=org-a`, { headers })).json())
      .toMatchObject({ tenantId: "org-b", roles: ["viewer"], permissions: ["workflow.read", "session.read", "agent.read", "skill.read", "space.read"] });
    // 管理员角色不能越过未完成隔离的能力白名单。
    expect((await fetch(`${baseURL}/api/workflow-runs/run/events`, { headers })).status).toBe(403);
    expect(state.upstreamHits).toBe(0);
  }, 15_000);

  it("无角色会话不给业务权限；新登录读取降权结果，签名注销撤销旧授权会话", async () => {
    const { baseURL, issuer, privateKey, state } = await fixture();
    const withoutRoles = await login(baseURL, issuer);
    expect(await (await fetch(`${baseURL}/api/auth/session`, { headers: { Cookie: withoutRoles.jar.header() } })).json())
      .toMatchObject({ roles: [], permissions: [] });
    state.organizationRoles = { "org-a": ["admin"] };
    const elevated = await login(baseURL, issuer);
    const oldHeaders = { Cookie: elevated.jar.header() };
    state.organizationRoles = { "org-a": ["viewer"] };
    const downgraded = await login(baseURL, issuer);
    expect(await (await fetch(`${baseURL}/api/auth/session`, { headers: { Cookie: downgraded.jar.header() } })).json())
      .toMatchObject({ roles: ["viewer"], permissions: ["workflow.read", "session.read", "agent.read", "skill.read", "space.read"] });
    // 声明为固定会话快照；变更 IdP 角色本身不会主动推送到已有会话。
    expect(await (await fetch(`${baseURL}/api/auth/session`, { headers: oldHeaders })).json()).toMatchObject({ roles: ["admin"] });
    const token = await new SignJWT({ sid: "sid-1", events: { "http://schemas.openid.net/event/backchannel-logout": {} } })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" }).setIssuer(issuer).setAudience("orbit-web")
      .setSubject("user-1").setIssuedAt().sign(privateKey);
    expect((await fetch(`${baseURL}/auth/backchannel-logout`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ logout_token: token }),
    })).status).toBe(204);
    expect((await fetch(`${baseURL}/api/auth/session`, { headers: oldHeaders })).status).toBe(401);
  }, 15_000);

  it("签名正确但角色映射畸形或为非成员组织授权时仍拒绝登录", async () => {
    const { baseURL, issuer, state } = await fixture();
    for (const roles of [null, { "org-x": ["admin"] }, { "org-a": ["root"] }, { "org-a": "admin" }]) {
      state.organizationRoles = roles;
      const { jar, callback } = await login(baseURL, issuer);
      expect(callback.status).toBe(401);
      expect((await fetch(`${baseURL}/api/auth/session`, { headers: { Cookie: jar.header() } })).status).toBe(401);
    }
  }, 15_000);

  it("completes real code+PKCE login, isolates selected tenant, and denies unisolated routes", async () => {
    const { baseURL, issuer, sessionStorePath, state } = await fixture();
    const anonymous = await fetch(`${baseURL}/api/sessions`);
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("access-control-allow-origin")).toBeNull();
    const { jar, callback } = await login(baseURL, issuer);
    expect(state).toMatchObject({ clientAuthValid: true, pkceValid: true });
    expect(callback.status).toBe(302);
    expect(state.tokenHits).toBe(1);
    const authorized = (path: string, init: RequestInit = {}) => fetch(`${baseURL}${path}`, { ...init, headers: { Cookie: jar.header(), ...init.headers } });
    const session = await authorized("/api/auth/session");
    const db = new Database(sessionStorePath, { readonly: true });
    const rows = db.prepare("SELECT revoked, expires_at, length(payload_json) as size, payload_json FROM oidc_sessions").all() as Array<{ revoked: number; expires_at: number; size: number; payload_json: string }>;
    db.close();
    const sessionMetadata = rows.map((row) => { const payload = JSON.parse(row.payload_json); return { revoked: row.revoked, hasIdToken: !!payload.data?.id_token, hasIdentity: !!payload.data?.orbitIdentity, expValid: row.expires_at > Date.now() }; });
    expect({ cookieNames: jar.names(), sessionMetadata }).toEqual({ cookieNames: ["orbit_session"], sessionMetadata: [{ revoked: 0, hasIdToken: true, hasIdentity: true, expValid: true }] });
    expect(session.status).toBe(200);
    expect(await session.json()).toMatchObject({ tenantId: "org-a", organizations: [{ id: "org-a" }, { id: "org-b" }] });
    expect(session.headers.get("access-control-allow-origin")).toBeNull();
    const stored = await readFile(sessionStorePath, "utf8");
    expect(stored.toString()).not.toContain("access-secret-not-to-persist");
    expect(stored.toString()).not.toContain("refresh-secret-not-to-persist");
    const write = (path: string, method: string, body: unknown, headers: Record<string, string> = {}) => authorized(path, {
      method, headers: { Origin: baseURL, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
    });
    expect((await write("/api/profile", "PUT", { displayName: "Alpha" })).status).toBe(200);
    expect((await write("/api/auth/tenant", "POST", { tenantId: "org-x" })).status).toBe(403);
    expect((await write("/api/auth/tenant", "POST", { tenantId: "org-b" })).status).toBe(200);
    const switched = await authorized("/api/profile");
    expect(await switched.json()).toMatchObject({ profile: { displayName: "本地用户" } });
    expect((await write("/api/profile", "PUT", { displayName: "Beta" }, { Origin: "https://evil.example" })).status).toBe(403);
    for (const path of ["/api/workbench/capabilities", "/api/workbench/sessions", "/api/workbench/sessions/s/events", "/api/agent-builder/profile", "/api/agent-builder/catalog", "/api/agent-builder/sessions", "/api/agent-builder/sessions/s/turns/t", "/api/sessions", "/api/workflows", "/api/workflows/validations", "/api/skills", "/api/workflow-runs/run/events", "/api/workflow-runs/activity", "/api/events/stream", "/api/audit/events", "/api/profile/", "/api/%70rofile"]) {
      const response = await authorized(path);
      expect(response.status, path).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "SAAS_CAPABILITY_NOT_ISOLATED" } });
    }
    expect((await write("/api/workbench/sessions/s/messages", "POST", { turnId: "t", revision: 0, message: "x" })).status).toBe(403);
    expect((await write("/api/workbench/internal/tools", "POST", {})).status).toBe(403);
    expect((await write("/api/search/query", "POST", { query: "private" })).status).toBe(403);
    expect((await write("/api/workflow-runs/run/retry", "POST", {})).status).toBe(403);
    expect((await write("/api/agent-builder/sessions/s/plan/undo", "POST", {})).status).toBe(403);
    expect((await write("/api/agent-builder/sessions/s/profile", "POST", {})).status).toBe(403);
    expect((await write("/api/agent-builder/sessions", "POST", { modelId: "qa" })).status).toBe(403);
    expect((await write("/api/agent-builder/sessions/s/turns/t/cancel", "POST", {})).status).toBe(403);
    expect(state.upstreamHits).toBe(0);
  }, 15_000);

  it("rejects forged state and enforces logout replay and signed backchannel logout", async () => {
    const { baseURL, issuer, privateKey } = await fixture();
    const start = await fetch(`${baseURL}/auth/login`, { redirect: "manual" });
    const provider = await fetch(start.headers.get("location")!, { redirect: "manual" });
    const forged = new URL(provider.headers.get("location")!);
    forged.searchParams.set("state", "forged-state");
    const transaction = start.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
    expect((await fetch(forged, { headers: { Cookie: transaction }, redirect: "manual" })).status).toBe(401);
    const { jar, callback } = await login(baseURL, issuer);
    expect(callback.status).toBe(302);
    const oldCookie = jar.header();
    const logout = await fetch(`${baseURL}/api/auth/logout`, { method: "POST", headers: { Cookie: oldCookie, Origin: baseURL }, redirect: "manual" });
    expect(logout.status).toBe(200);
    expect((await fetch(`${baseURL}/api/auth/session`, { headers: { Cookie: oldCookie } })).status).toBe(401);
    const second = await login(baseURL, issuer);
    expect(second.callback.status).toBe(302);
    const { privateKey: forgedKey } = await generateKeyPair("RS256");
    const forgedToken = await new SignJWT({ sid: "sid-1", events: { "http://schemas.openid.net/event/backchannel-logout": {} } })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" }).setIssuer(issuer).setAudience("orbit-web")
      .setSubject("user-1").setIssuedAt().sign(forgedKey);
    const forgedLogout = await fetch(`${baseURL}/auth/backchannel-logout`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ logout_token: forgedToken }),
    });
    expect(forgedLogout.status).toBeGreaterThanOrEqual(400);
    expect((await fetch(`${baseURL}/api/auth/session`, { headers: { Cookie: second.jar.header() } })).status).toBe(200);
    const token = await new SignJWT({ sid: "sid-1", events: { "http://schemas.openid.net/event/backchannel-logout": {} } })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" }).setIssuer(issuer).setAudience("orbit-web")
      .setSubject("user-1").setIssuedAt().sign(privateKey);
    const revoke = await fetch(`${baseURL}/auth/backchannel-logout`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ logout_token: token }) });
    expect(revoke.status).toBe(204);
    expect((await fetch(`${baseURL}/api/auth/session`, { headers: { Cookie: second.jar.header() } })).status).toBe(401);
  }, 15_000);

  it("refuses invalid issuer, audience, nonce, signature and missing organization", async () => {
    const { baseURL, issuer, state } = await fixture();
    for (const variant of ["issuer", "audience", "nonce", "signature", "organization"]) {
      state.variant = variant;
      const { jar, callback } = await login(baseURL, issuer);
      expect(callback.status, variant).toBe(401);
      expect(jar.names(), variant).not.toContain("orbit_session");
      expect((await fetch(`${baseURL}/api/auth/session`, { headers: { Cookie: jar.header() } })).status, variant).toBe(401);
    }
  }, 15_000);
});
