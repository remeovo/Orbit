import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { createTestHttpsProxy } from "../../../../scripts/test-https-proxy.mjs";
import { createBffHttpServer } from "../../src/server.js";
import { WorkflowDatabase } from "../../src/storage/workflow-database.js";
import { createKeycloakFixture } from "../helpers/keycloak-fixture.js";
import { createStaticWebFixture } from "../helpers/static-web-fixture.mjs";
import { builtinNodeRegistry } from "@orbit/workflow-core";
import { ORGANIZATION_WORKFLOW_APPROVAL_POLICY, type BrowserIdentitySession, type BrowserWorkflowRun } from "@orbit/runtime-contracts";
import { cleanupFixture, listenHttp, startAgentProcess, stopAgent } from "../helpers/workflow-http-fixture.js";
import { createTestDraft } from "../unit/workflows/test-fixtures.js";

const configPath = process.env.ORBIT_KEYCLOAK_FIXTURE_PATH;
const path = "/api/organization-agent-spaces";
const close = (server: Server) => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });

it.skipIf(!configPath || process.env.ORBIT_ORGANIZATION_SPACE_BROWSER_SMOKE !== "1")("真实 Keycloak 和 Chrome：组织空间 Workflow 绑定、运行、恢复和撤权", async () => {
  const cleanup: Array<() => Promise<unknown>> = [];
  try {
    const root = await mkdtemp(join(tmpdir(), "orbit-org-spaces-browser-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const tls = JSON.parse(await readFile(configPath!, "utf8"));
    const web = createStaticWebFixture();
    cleanup.push(() => close(web));
    const webURL = await listenHttp(web);
    let backend: string | undefined;
    const proxy = await createTestHttpsProxy(tls.keyPath, tls.certPath, (requestPath: string) =>
      /^\/(studio(?:\?|$)|assets\/)/.test(requestPath) ? webURL : backend);
    cleanup.push(() => close(proxy));
    const baseURL = (await listenHttp(proxy)).replace("http:", "https:");
    const keycloak = await createKeycloakFixture(configPath!, baseURL);
    cleanup.push(keycloak.close);
    await keycloak.setRoles("alice", ["admin"]);
    await keycloak.addMembership("alice", "beta", ["viewer"]);
    await keycloak.setRoles("bob", ["approver"]);
    const token = randomUUID().replaceAll("-", "");
    const agent = await startAgentProcess(root, token);
    cleanup.push(() => stopAgent(agent.child));
    const sessionSecret = randomUUID().replaceAll("-", "").repeat(2);
    const workflowDataRoot = join(root, "workflows");
    const startBff = (dataRoot = workflowDataRoot) => createBffHttpServer({
      agentBaseUrl: agent.baseURL, agentServiceToken: token, filePath: join(root, "business.json"),
      workflowDataRoot: dataRoot, skillDataRoot: join(root, "skills"),
      identity: { mode: "saas", baseURL, issuerBaseURL: keycloak.issuer, jwksURL: `${keycloak.issuer}/protocol/openid-connect/certs`,
        clientID: keycloak.clientID, clientSecret: keycloak.clientSecret, sessionSecret,
        sessionStorePath: join(root, "sessions.sqlite"), organizationSpaceAccess: "restricted", workflowAccess: "restricted" },
    });
    let bff = await startBff();
    cleanup.push(() => close(bff));
    backend = await listenHttp(bff);
    const readiness = await fetch(`${baseURL}/api/readyz`, { signal: AbortSignal.timeout(5_000) });
    expect(readiness.status).toBe(200);
    expect(await readiness.json()).toEqual({ ok: true, ready: true });
    const capabilities = await fetch(`${baseURL}/api/auth/config`, { signal: AbortSignal.timeout(5_000) });
    expect(capabilities.status).toBe(200);
    expect(await capabilities.json()).toMatchObject({ mode: "saas", workflowAccess: "restricted", organizationSpaceAccess: "restricted" });
    const browser = await chromium.launch({ executablePath: process.env.ORBIT_BROWSER_EXECUTABLE });
    cleanup.push(() => browser.close());
    const open = async (user: string, viewport: { width: number; height: number }) => {
      const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport });
      page.setDefaultTimeout(12_000);
      await page.goto(`${baseURL}/studio`);
      await page.getByRole("link", { name: "登录", exact: true }).click();
      const credentials = keycloak.browserCredentials(user);
      const username = page.locator('input[name="username"]');
      const password = page.locator('input[name="password"]');
      const submit = page.locator('button[type="submit"], input[type="submit"]').first();
      await username.fill(credentials.username);
      if (!(await password.isVisible())) await submit.click();
      await password.fill(credentials.password);
      await submit.click();
      await page.getByRole("navigation", { name: "组织工作台" }).getByRole("button", { name: "组织空间", exact: true }).click();
      await page.getByRole("heading", { name: "组织空间", exact: true }).waitFor();
      const response = await page.request.get(`${baseURL}/api/auth/session`);
      expect(response.status()).toBe(200);
      const session: BrowserIdentitySession = await response.json();
      return { page, session, subject: session.user.subject };
    };
    const admin = await open("alice", { width: 1280, height: 820 });
    const member = await open("bob", { width: 390, height: 844 });
    const other = await open("mallory", { width: 900, height: 700 });
    expect(admin.session).toMatchObject({ tenantId: keycloak.orgs.alpha, roles: ["admin"] });
    expect(member.session).toMatchObject({ tenantId: keycloak.orgs.alpha, roles: ["approver"] });
    expect(other.session).toMatchObject({ tenantId: keycloak.orgs.beta, roles: ["admin"] });
    const name = "Alpha 销售空间";
    await admin.page.getByLabel("新空间名称").fill(name);
    const created = admin.page.waitForResponse(response => response.url() === baseURL + path && response.request().method() === "POST");
    await admin.page.getByRole("button", { name: "创建空间", exact: true }).click();
    const createdResponse = await created;
    expect(createdResponse.status()).toBe(201);
    const spaceURL = `${baseURL}${path}/${(await createdResponse.json()).data.id}`;
    await admin.page.getByRole("heading", { name, exact: true }).waitFor();
    const adminFiles = admin.page.getByRole("region", { name: "空间文件", exact: true });
    await adminFiles.getByText("空间暂无可下载的文件。", { exact: true }).waitFor();
    await adminFiles.getByLabel("上传 CSV", { exact: true }).waitFor();
    expect((await other.page.request.get(spaceURL)).status()).toBe(404);
    expect(await member.page.getByRole("button", { name: "创建空间" }).count()).toBe(0);
    expect((await member.page.request.get(spaceURL)).status()).toBe(404);
    await admin.page.getByLabel("成员账号 ID").fill(member.subject);
    await admin.page.getByLabel("空间角色").selectOption("editor");
    await admin.page.getByRole("button", { name: "保存成员权限" }).click();
    const memberRow = admin.page.getByRole("listitem").filter({ hasText: member.subject });
    await memberRow.getByText(/编辑者/).waitFor();

    const draft = { ...createTestDraft("monthly-sales"), name: "销售月报" };
    const start = draft.nodes.find(node => node.kind === "builtin" && node.type === "start");
    const end = draft.nodes.find(node => node.kind === "builtin" && node.type === "end");
    if (start?.kind !== "builtin" || start.type !== "start" || end?.kind !== "builtin" || end.type !== "end") throw new Error("Missing workflow boundaries");
    start.config.inputs.push(
      { id: "month", name: "报表月份", dataType: "string", required: true },
      { id: "spaceFiles", name: "销售 CSV（先本期，再上期）", dataType: "array", required: true },
    );
    start.ports = builtinNodeRegistry.get("start")!.createPorts(start.config);
    end.config.outputs.push({ id: "csv", name: "Report", value: { scope: "workflow-input", inputId: "spaceFiles", path: ["0", "csv"] } });
    const approval = builtinNodeRegistry.get("human-approval")!;
    const config = { ...approval.createDefaultConfig(), policyId: ORGANIZATION_WORKFLOW_APPROVAL_POLICY };
    draft.nodes.splice(1, 0, { kind: "builtin", id: "approval", type: "human-approval", version: approval.version,
      label: "审批销售月报", position: { x: 0, y: 80 }, config, ports: approval.createPorts(config) });
    draft.edges = [
      { id: "request", source: { nodeId: "start", portId: "out" }, target: { nodeId: "approval", portId: "in" } },
      { id: "finish", source: { nodeId: "approval", portId: "approved" }, target: { nodeId: "end", portId: "in" } },
    ];
    const workflowURL = `${baseURL}/api/workflows`;
    const setup = (url: string, data: object) => admin.page.request.post(url, { data, headers: { Origin: baseURL } });
    const saved = await setup(workflowURL, { draft });
    expect(saved.status(), await saved.text()).toBe(201);
    const published = await setup(`${workflowURL}/${draft.id}/publish`, { expectedRevision: 0 });
    expect(published.status(), await published.text()).toBe(201);
    const workflows = admin.page.getByRole("region", { name: "空间 Workflow" });
    await workflows.getByRole("button", { name: "刷新 Workflow" }).click();
    await workflows.getByRole("button", { name: "已发布 Workflow", exact: true }).click();
    await admin.page.getByRole("option", { name: "销售月报 · v1", exact: true }).click();
    await workflows.getByRole("button", { name: "加入 Workflow", exact: true }).click();
    const bound = workflows.getByRole("listitem").filter({ hasText: "销售月报 · v1" });
    await bound.waitFor();
    const updatedDraft = structuredClone(draft);
    const updatedStart = updatedDraft.nodes.find(node => node.id === "start");
    if (updatedStart?.kind !== "builtin" || updatedStart.type !== "start") throw new Error("Missing updated start node");
    const month = updatedStart.config.inputs.find(field => field.id === "month")!;
    month.name = "新版月份";
    updatedStart.ports = builtinNodeRegistry.get("start")!.createPorts(updatedStart.config);
    const updated = await admin.page.request.put(`${workflowURL}/${draft.id}`, { data: { draft: updatedDraft, expectedRevision: 0 }, headers: { Origin: baseURL } });
    expect(updated.status(), await updated.text()).toBe(200);
    const publishedAgain = await setup(`${workflowURL}/${draft.id}/publish`, { expectedRevision: 1 });
    expect(publishedAgain.status(), await publishedAgain.text()).toBe(201);
    await member.page.getByRole("button", { name: "刷新空间" }).click();
    await member.page.getByText("你的空间角色为编辑者。", { exact: true }).waitFor();
    const memberWorkflows = member.page.getByRole("region", { name: "空间 Workflow" });
    await memberWorkflows.getByText("销售月报 · v1", { exact: true }).waitFor();
    expect(await memberWorkflows.getByRole("button", { name: "加入 Workflow", exact: true }).count()).toBe(0);
    const filesURL = `${spaceURL}/files`;
    const csv = "region,total\nEast,30\n";
    const previousCsv = "region,total\nEast,20\n";
    const memberFiles = member.page.getByRole("region", { name: "空间文件", exact: true });
    const memberUpload = memberFiles.getByLabel("上传 CSV", { exact: true });
    await memberUpload.setInputFiles({ name: "invalid.csv", mimeType: "text/csv", buffer: Buffer.from([0xff]) });
    await memberFiles.getByRole("alert").getByText("无法读取文件。请将表格保存为 UTF-8 CSV 后重试。", { exact: true }).waitFor();
    expect((await (await member.page.request.get(filesURL)).json()).data).toEqual([]);
    const [uploaded] = await Promise.all([
      member.page.waitForResponse(reply => reply.url() === filesURL && reply.request().method() === "POST"),
      memberUpload.setInputFiles({ name: "sales.csv", mimeType: "text/csv", buffer: Buffer.from(csv) }),
    ]);
    expect(uploaded.status(), await uploaded.text()).toBe(200);
    await memberFiles.getByRole("link", { name: "下载 sales.csv", exact: true }).waitFor();
    await memberFiles.getByRole("alert").waitFor({ state: "hidden" });
    await admin.page.getByRole("button", { name: "在空间中新建对话", exact: true }).click();
    const rail = admin.page.getByRole("complementary", { name, exact: true });
    await rail.waitFor();
    await admin.page.setViewportSize({ width: 390, height: 844 });
    const chatColumn = (await admin.page.getByRole("region", { name: "会话消息" }).boundingBox())!;
    const railColumn = (await rail.boundingBox())!;
    expect(railColumn.x).toBeGreaterThanOrEqual(chatColumn.x + chatColumn.width);
    await admin.page.getByRole("button", { name: "收起 Agent 空间", exact: true }).click();
    expect(await rail.isVisible()).toBe(false);
    await admin.page.getByRole("button", { name: "展开 Agent 空间", exact: true }).click();
    const upload = async (fileName: string, content: string) => {
      const field = rail.getByLabel("上传 Workflow 输入 CSV");
      await expect.poll(() => field.isEnabled()).toBe(true);
      const [response] = await Promise.all([
        admin.page.waitForResponse(reply => reply.url() === `${spaceURL}/files` && reply.request().method() === "POST"),
        field.setInputFiles({ name: fileName, mimeType: "text/csv", buffer: Buffer.from(content) }),
      ]);
      expect(response.status()).toBe(200);
    };
    await upload("previous.csv", previousCsv);
    const launch = async () => {
      await rail.getByRole("button", { name: "销售月报", exact: true }).click();
      const startButton = rail.getByRole("button", { name: "运行 Workflow", exact: true });
      await rail.getByRole("textbox", { name: "报表月份", exact: true }).waitFor();
      expect(await rail.getByRole("textbox", { name: "新版月份", exact: true }).count()).toBe(0);
      expect(await rail.getByRole("textbox", { name: "空间 Workflow 输入 JSON" }).count()).toBe(0);
      {
        const advanced = rail.getByRole("checkbox", { name: "高级 JSON 输入" });
        await advanced.check();
        await rail.getByRole("textbox", { name: "空间 Workflow 输入 JSON" }).fill("{");
        await startButton.click();
        await rail.getByRole("alert").getByText("运行输入需要是有效的 JSON 对象。", { exact: true }).waitFor();
        await advanced.uncheck();
      }
      await startButton.click();
      await rail.getByRole("alert").getByText("报表月份 是必填输入。", { exact: true }).waitFor();
      await rail.getByRole("textbox", { name: "报表月份", exact: true }).fill("2026-12");
      await startButton.click();
      await rail.getByRole("alert").getByText("请选择第一份 CSV。", { exact: true }).waitFor();
      const choose = async (label: string, file: string) => {
        await rail.getByRole("button", { name: label, exact: true }).click();
        await admin.page.getByRole("option", { name: file, exact: true }).click();
      };
      // 先点第二个位置，仍须按表单槽位传给 Runtime。
      await choose("第二份 CSV（可选）", "previous.csv");
      await choose("第一份 CSV", "sales.csv");
      const output = rail.getByRole("textbox", { name: "CSV 产物文件名（可选）" });
      expect(await output.inputValue()).toBe("report.csv");
      await output.fill("monthly-report.csv");
      const [response] = await Promise.all([
        admin.page.waitForResponse(reply => /\/api\/organization-workbench\/sessions\/[^/]+\/messages$/.test(reply.url()) && reply.request().method() === "POST"),
        startButton.click(),
      ]);
      expect(response.status(), await response.text()).toBe(202);
      return { turn: (await response.json()).data.turn, messageURL: response.url(), input: response.request().postDataJSON() };
    };
    const first = await launch();
    expect(first.turn.workflowRun).toMatchObject({ workflowId: draft.id, version: 1 });
    const runURL = (runId: string) => `${baseURL}/api/workflow-runs/${runId}`;
    const runId = first.turn.workflowRun.runId as string;
    const runDetail = rail.getByRole("region", { name: "运行详情" });
    await runDetail.getByText("等待审批", { exact: true }).waitFor();
    expect((await member.page.request.get(first.messageURL.replace(/\/messages$/, ""))).status()).toBe(404);
    expect((await other.page.request.get(runURL(runId))).status()).toBe(404);
    const waiting: BrowserWorkflowRun = (await (await member.page.request.get(runURL(runId))).json()).data;
    expect(waiting).toMatchObject({ versionId: first.turn.workflowRun.versionId, initiatedBy: admin.subject, inputs: {
      month: "2026-12", spaceFiles: [{ name: "sales.csv", csv }, { name: "previous.csv", csv: previousCsv }],
    } });
    const interrupt = waiting.waiting?.waiting;
    if (interrupt?.kind !== "approval") throw new Error("Expected the space Workflow to wait for approval");
    const decision = { interruptId: interrupt.interruptId, idempotencyKey: randomUUID(), action: "approve", data: {} };
    expect((await setup(`${runURL(runId)}/resume`, decision)).status()).toBe(403);

    await close(bff);
    bff = await startBff();
    backend = await listenHttp(bff);
    await admin.page.reload();
    await runDetail.getByText("等待审批", { exact: true }).waitFor();
    const replay = await setup(first.messageURL, first.input);
    expect(replay.status()).toBe(202);
    expect((await replay.json()).data).toMatchObject({ replayed: true, turn: { workflowRun: { runId } } });
    const inboxURL = `${baseURL}/api/workflow-approvals`;
    expect((await (await other.page.request.get(inboxURL)).json()).data.items).toEqual([]);
    const ownInbox = await admin.page.request.get(inboxURL);
    expect(ownInbox.status(), await ownInbox.text()).toBe(200);
    expect((await ownInbox.json()).data.items).toEqual([]);
    expect((await setup(`${spaceURL}/members`, { subject: member.subject, role: null })).status()).toBe(200);
    expect((await (await member.page.request.get(inboxURL)).json()).data.items).toEqual([]);
    expect((await member.page.request.get(runURL(runId))).status()).toBe(404);
    expect((await setup(`${spaceURL}/members`, { subject: member.subject, role: "editor" })).status()).toBe(200);
    await member.page.getByRole("navigation", { name: "组织工作台" }).getByRole("button", { name: "待我审批", exact: true }).click();
    const inbox = member.page.getByRole("region", { name: "审批待办", exact: true });
    await inbox.getByRole("button", { name: "销售月报", exact: true }).click();
    const [approved] = await Promise.all([
      member.page.waitForResponse(response => response.url() === `${runURL(runId)}/resume` && response.request().method() === "POST"),
      member.page.getByRole("button", { name: "同意并继续", exact: true }).click(),
    ]);
    expect(approved.status(), await approved.text()).toBe(200);
    await inbox.getByText("暂无待审批运行。", { exact: true }).waitFor();
    await member.page.getByRole("navigation", { name: "组织工作台" }).getByRole("button", { name: "组织空间", exact: true }).click();
    await runDetail.getByText("已完成", { exact: true }).waitFor();
    const download = runDetail.getByRole("link", { name: "下载产物 monthly-report.csv", exact: true });
    const [report] = await Promise.all([admin.page.waitForEvent("download"), download.click()]);
    expect(await readFile((await report.path())!, "utf8")).toBe(csv);
    const files = (await (await member.page.request.get(filesURL)).json()).data;
    expect(files.filter((file: { workflowRunId?: string }) => file.workflowRunId === runId)).toHaveLength(1);
    expect((await other.page.request.get(filesURL)).status()).toBe(404);
    const restoredRoot = join(root, "restored-workflows"), snapshot = "space-recovery.sqlite";
    await mkdir(join(restoredRoot, "backups"), { recursive: true });
    const liveDatabase = new Database(join(workflowDataRoot, "workflows.sqlite"), { readonly: true, fileMustExist: true });
    try { await liveDatabase.backup(join(restoredRoot, "backups", snapshot)); }
    finally { liveDatabase.close(); }
    await WorkflowDatabase.restoreOffline({ workflowDataRoot: restoredRoot, requireTenantContext: true }, snapshot);
    await close(bff);
    bff = await startBff(restoredRoot);
    backend = await listenHttp(bff);
    await admin.page.reload();
    await download.waitFor();
    const [restoredReport] = await Promise.all([admin.page.waitForEvent("download"), download.click()]);
    expect(await readFile((await restoredReport.path())!, "utf8")).toBe(csv);
    expect((await (await member.page.request.get(filesURL)).json()).data).toEqual(files);
    const restoredRun = await member.page.request.get(runURL(runId));
    expect(restoredRun.status(), await restoredRun.text()).toBe(200);
    expect((await restoredRun.json()).data).toMatchObject({ status: "succeeded", spaceWorkflow: { artifact: { name: "monthly-report.csv", workflowRunId: runId } } });
    expect((await other.page.request.get(runURL(runId))).status()).toBe(404);

    await memberFiles.getByRole("button", { name: "刷新文件", exact: true }).click();
    const fileSearch = memberFiles.getByRole("searchbox", { name: "搜索文件名", exact: true });
    await fileSearch.fill("  MISSING ");
    await memberFiles.getByText("没有匹配的文件。", { exact: true }).waitFor();
    await fileSearch.fill(" SALES ");
    const salesRow = memberFiles.getByRole("listitem").filter({ hasText: "sales.csv" });
    await salesRow.getByText(/上传文件/).waitFor();
    expect(await memberFiles.getByRole("listitem").count()).toBe(1);
    await fileSearch.fill("monthly-report");
    const reportRow = memberFiles.getByRole("listitem").filter({ hasText: "monthly-report.csv" });
    await reportRow.getByText(/Workflow 产物/).waitFor();
    expect(await memberFiles.getByRole("listitem").count()).toBe(1);
    const reportLink = reportRow.getByRole("link", { name: "下载 monthly-report.csv", exact: true });
    const [memberReport] = await Promise.all([member.page.waitForEvent("download"), reportLink.click()]);
    expect(await readFile((await memberReport.path())!, "utf8")).toBe(csv);
    expect(await other.page.getByRole("region", { name: "空间文件", exact: true }).count()).toBe(0);

    const beforeReuse = await admin.page.request.get(first.messageURL.replace(/\/messages$/, ""));
    const revision = (await beforeReuse.json()).data.revision;
    await rail.getByRole("button", { name: "沿用本次输入", exact: true }).click();
    const monthField = rail.getByRole("textbox", { name: "报表月份", exact: true });
    await expect.poll(() => monthField.inputValue()).toBe("2026-12");
    const firstFile = rail.getByRole("button", { name: "第一份 CSV", exact: true });
    await firstFile.getByText("sales.csv", { exact: true }).waitFor();
    await rail.getByRole("button", { name: "第二份 CSV（可选）", exact: true }).getByText("previous.csv", { exact: true }).waitFor();
    expect(await rail.getByRole("textbox", { name: "CSV 产物文件名（可选）" }).inputValue()).toBe("monthly-report.csv");
    const afterReuse = await admin.page.request.get(first.messageURL.replace(/\/messages$/, ""));
    expect((await afterReuse.json()).data.revision).toBe(revision);
    await monthField.fill("2027-01");
    await firstFile.click();
    await admin.page.getByRole("option", { name: "monthly-report.csv", exact: true }).click();
    const [second] = await Promise.all([
      admin.page.waitForResponse(reply => reply.url() === first.messageURL && reply.request().method() === "POST"),
      rail.getByRole("button", { name: "运行 Workflow", exact: true }).click(),
    ]);
    expect(second.status(), await second.text()).toBe(202);
    const secondId = (await second.json()).data.turn.workflowRun.runId as string;
    expect(secondId).not.toBe(runId);
    await runDetail.getByText("等待审批", { exact: true }).waitFor();
    const next = (await (await member.page.request.get(runURL(secondId))).json()).data as BrowserWorkflowRun;
    expect(next.inputs).toMatchObject({ month: "2027-01", spaceFiles: [{ name: "monthly-report.csv", csv }, { name: "previous.csv", csv: previousCsv }] });
    expect((await (await member.page.request.get(inboxURL)).json()).data.items).toMatchObject([{ id: secondId }]);
    await admin.page.setViewportSize({ width: 1280, height: 820 });
    await admin.page.getByRole("navigation", { name: "组织工作台" }).getByRole("button", { name: "组织空间", exact: true }).click();
    await bound.waitFor();
    const [removed] = await Promise.all([
      admin.page.waitForResponse(response => response.url().startsWith(`${spaceURL}/workflows/`) && response.request().method() === "DELETE"),
      bound.getByRole("button", { name: "移出 销售月报 · v1", exact: true }).click(),
    ]);
    expect(removed.status(), await removed.text()).toBe(200);
    await bound.waitFor({ state: "hidden" });
    const nextInterrupt = next.waiting?.waiting;
    if (nextInterrupt?.kind !== "approval") throw new Error("Expected the reused artifact run to wait for approval");
    const denied = await member.page.request.post(`${runURL(secondId)}/resume`, {
      data: { ...decision, interruptId: nextInterrupt.interruptId, idempotencyKey: randomUUID() }, headers: { Origin: baseURL },
    });
    expect(denied.status(), await denied.text()).toBe(409);
    expect((await (await member.page.request.get(inboxURL)).json()).data.items).toEqual([]);
    await expect.poll(async () => (await (await member.page.request.get(runURL(secondId))).json()).data,
      { timeout: 15_000, intervals: [250, 500, 750] }).toMatchObject({ status: "cancelled", spaceWorkflow: { invalidated: true } });
    expect((await (await member.page.request.get(filesURL)).json()).data).toEqual(files);
    await memberWorkflows.getByRole("button", { name: "刷新 Workflow" }).click();
    await memberWorkflows.getByText("此空间暂无已绑定的 Workflow。", { exact: true }).waitFor();
    await memberRow.getByRole("button", { name: "编辑权限" }).click();
    await admin.page.getByLabel("空间角色").selectOption("viewer");
    await admin.page.getByRole("button", { name: "保存成员权限" }).click();
    await memberRow.getByText(/查看者/).waitFor();
    await member.page.getByRole("button", { name: "刷新详情" }).click();
    await member.page.getByText("你的空间角色为查看者。", { exact: true }).waitFor();
    expect(await memberUpload.count()).toBe(0);
    const blockedUpload = await member.page.request.post(filesURL, { data: { name: "blocked.csv", csv }, headers: { Origin: baseURL } });
    expect(blockedUpload.status(), await blockedUpload.text()).toBe(403);
    const reportPath = await reportLink.getAttribute("href");
    const viewerReport = await member.page.request.get(`${baseURL}${reportPath}`);
    expect(viewerReport.status()).toBe(200);
    expect(await viewerReport.text()).toBe(csv);

    await admin.page.getByRole("button", { name: "当前组织", exact: true }).click();
    await admin.page.getByRole("option", { name: "beta", exact: true }).click();
    await admin.page.getByRole("navigation", { name: "组织工作台" }).getByRole("button", { name: "组织空间", exact: true }).click();
    await admin.page.getByRole("heading", { name: "暂无可访问的组织空间" }).waitFor();
    expect((await admin.page.request.get(spaceURL)).status()).toBe(404);
    await admin.page.getByRole("button", { name: "当前组织", exact: true }).click();
    await admin.page.getByRole("option", { name: "alpha", exact: true }).click();
    await admin.page.getByRole("navigation", { name: "组织工作台" }).getByRole("button", { name: "组织空间", exact: true }).click();
    await memberRow.getByRole("button", { name: "移除" }).click();
    await memberRow.waitFor({ state: "hidden" });
    await memberFiles.getByRole("button", { name: "刷新文件", exact: true }).click();
    await memberFiles.getByRole("alert").waitFor();
    expect(await memberFiles.getByRole("link").count()).toBe(0);
    expect((await member.page.request.get(`${baseURL}${reportPath}`)).status()).toBe(404);
    await member.page.getByRole("button", { name: "刷新详情" }).click();
    await member.page.getByRole("heading", { name: "暂无可访问的组织空间" }).waitFor();
    expect(await memberFiles.count()).toBe(0);
    expect((await member.page.request.get(spaceURL)).status()).toBe(404);

    await admin.page.getByLabel("成员账号 ID").fill(member.subject);
    await admin.page.getByRole("button", { name: "保存成员权限" }).click();
    await memberRow.waitFor();
    expect((await member.page.request.get(spaceURL)).status()).toBe(200);
    await keycloak.removeMembership("bob");
    await keycloak.logout("bob");
    await expect.poll(async () => (await member.page.request.get(spaceURL)).status(), { timeout: 12_000 }).toBe(401);
    await member.page.reload();
    await member.page.getByRole("heading", { name: "登录 Orbit" }).waitFor();
  } finally { await cleanupFixture(cleanup); }
}, 100_000);
