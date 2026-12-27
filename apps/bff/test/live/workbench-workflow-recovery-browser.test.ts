import { createServer, request, type Server } from "node:http";
import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot, WorkflowVersion } from "@orbit/workflow-core";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { contractArchiveReceipt, startContractArchiveService } from "../../../agent-cli/test/fixtures/contract-archive-service.js";
import { contractReport, contractText, shipmentAudit, shipmentText, shipmentTranslation, startContractRecoveryFixture } from "../../../agent-cli/test/fixtures/workflow-crash-recovery.js";
import { createStaticWebFixture } from "../helpers/static-web-fixture.mjs";
import { cleanupFixture, listenHttp } from "../helpers/workflow-http-fixture.js";

const executable = process.env.ORBIT_BROWSER_EXECUTABLE;
const close = (server: Server) => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });

async function openWorkbench(apiUrl: string, cleanups: Array<() => Promise<void>>) {
  const web = createStaticWebFixture();
  const webUrl = await listenHttp(web);
  cleanups.push(() => close(web));
  const proxy = createServer((req, res) => {
    const path = req.url ?? "/";
    const upstream = request(new URL(path, path.startsWith("/api/") ? apiUrl : webUrl), { method: req.method, headers: req.headers }, response => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  const origin = await listenHttp(proxy);
  cleanups.push(() => close(proxy));
  const browser = await chromium.launch({ executablePath: executable });
  cleanups.push(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 900 } });
  page.setDefaultTimeout(12_000);
  return { page, origin };
}

it.skipIf(!executable && process.env.ORBIT_WORKFLOW_RECOVERY_BROWSER !== "1")("Chrome 从主对话和运行中心继续同一条中断的合同审查", async () => {
  const qa = await startContractRecoveryFixture();
  const cleanups = [qa.close];
  try {
    const { origin, page } = await openWorkbench(qa.baseUrl, cleanups);
    await page.goto(`${origin}/studio`);
    await page.locator(".orbit-chat-prompt textarea").fill(`用合同审查流程提取条款、审查风险并生成报告。原文：${contractText}`);
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByRole("button", { name: "查看结果", exact: true }).waitFor();
    const sessionId = await page.evaluate(() => sessionStorage.getItem("orbit:workbench-session"));
    const view = await qa.api<WorkbenchSessionView>(`/api/workbench/sessions/${sessionId}`);
    const id = view.resources.find(resource => resource.type === "run")!.id;
    const wait = { timeout: 12_000, interval: 100 };
    const atAnalysis = (count: number) => vi.waitFor(() => expect(qa.requests.filter(item => item.body.model === "analyze")).toHaveLength(count), wait);
    await atAnalysis(1);
    await qa.restartAgent();
    await page.getByRole("button", { name: "查看结果", exact: true }).click();
    const workbench = page.getByRole("dialog", { name: "运行详情", exact: true });
    await workbench.getByRole("heading", { name: "在「风险审查」中断" }).waitFor();
    await workbench.getByRole("button", { name: "继续运行", exact: true }).click();
    await atAnalysis(2);
    await qa.restartAgent();
    await workbench.getByRole("button", { name: "关闭结果" }).click();
    await page.getByRole("button", { name: "Workflow", exact: true }).click();
    await page.getByRole("tab", { name: "运行中心" }).click();
    await page.getByRole("button", { name: "按运行类型筛选" }).click();
    await page.getByRole("option", { name: "草稿试跑", exact: true }).click();
    await page.getByRole("button", { name: /合同审查.*草稿试跑/ }).click();
    const center = page.getByRole("dialog", { name: "Workflow 运行详情" });
    await center.getByRole("heading", { name: "在「风险审查」中断" }).waitFor();
    qa.fault.holdAnalysis = false;
    await center.getByRole("button", { name: "继续运行", exact: true }).click();
    await center.getByText(contractReport, { exact: false }).waitFor();
    const done = await qa.api<WorkflowRunSnapshot>(`/api/workflow-runs/${id}`);
    expect(done).toMatchObject({ id, status: "succeeded", output: { result: { text: contractReport } } });
    expect(qa.requests.filter(item => item.body.model !== "driver").map(item => item.body.model))
      .toEqual(["extract", "analyze", "analyze", "analyze", "report"]);
  } finally { await cleanupFixture(cleanups); }
}, 60_000);

it.skipIf(!executable && process.env.ORBIT_WORKFLOW_RECOVERY_BROWSER !== "1")("Chrome 显示合同归档结果待核对并隐藏原输入复跑", async () => {
  const qa = await startContractRecoveryFixture({ holdTool: "write_file" });
  const cleanups = [qa.close];
  try {
    const { origin, page } = await openWorkbench(qa.baseUrl, cleanups);
    const wait = { timeout: 12_000, interval: 100 };
    const ledgerEntry = "write_file:contract-30-days.txt\n";
    const ledger = (times: number) => vi.waitFor(async () => expect(await readFile(qa.ledger, "utf8")).toBe(ledgerEntry.repeat(times)), wait);
    await page.goto(`${origin}/studio`);
    await page.locator(".orbit-chat-prompt textarea").fill(`帮我归档这份合同。${contractText}`);
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByRole("button", { name: "查看结果", exact: true }).waitFor();
    await ledger(1);
    await qa.restartAgent();
    await page.getByRole("button", { name: "查看结果", exact: true }).click();
    const workbench = page.getByRole("dialog", { name: "运行详情", exact: true });
    await workbench.getByRole("status").filter({ hasText: /^结果待核对/ }).waitFor();
    await workbench.getByText(/write_file 的写入结果待核对/).waitFor();
    expect(await workbench.getByRole("button", { name: "按原输入复跑" }).count()).toBe(0);
    expect(await workbench.getByRole("button", { name: "继续运行" }).count()).toBe(0);
    await workbench.getByRole("button", { name: "关闭结果" }).click();

    const version = await qa.api<WorkflowVersion>(`/api/workflows/${qa.draft.id}/publish`, { expectedRevision: qa.draft.revision });
    const run = await qa.api<WorkflowRunSnapshot>("/api/workflow-runs", { workflowId: qa.draft.id, mode: "production", versionId: version.id, inputs: { text: contractText } });
    await ledger(2);
    await qa.restartAgent();
    await page.getByRole("button", { name: "Workflow", exact: true }).click();
    await page.getByRole("tab", { name: "运行中心" }).click();
    await page.getByRole("button", { name: new RegExp(run.id.slice(0, 8)) }).click();
    const detail = page.getByRole("dialog", { name: "Workflow 运行详情" });
    await detail.getByText("结果待核对", { exact: true }).waitFor();
    expect(await detail.getByRole("button", { name: "使用原输入重跑" }).count()).toBe(0);
    expect(await readFile(qa.ledger, "utf8")).toBe(ledgerEntry.repeat(2));
  } finally { await cleanupFixture(cleanups); }
}, 60_000);


it.skipIf(!executable && process.env.ORBIT_WORKFLOW_RECOVERY_BROWSER !== "1")("Chrome 从运行中心重试失败报告，保留主对话的原归档回执", async () => {
  const qa = await startContractRecoveryFixture({ archiveThenReport: true });
  const cleanups = [qa.close];
  try {
    const { origin, page } = await openWorkbench(qa.baseUrl, cleanups);
    await page.goto(`${origin}/studio`);
    await page.locator(".orbit-chat-prompt textarea").fill(`归档合同并生成报告。${contractText}`);
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByRole("button", { name: "查看结果", exact: true }).click();
    const workbench = page.getByRole("dialog", { name: "运行详情", exact: true });
    await workbench.getByRole("heading", { name: "「报告生成」执行失败" }).waitFor();
    await workbench.getByRole("button", { name: "重试此步骤" }).waitFor();
    expect(await workbench.getByRole("button", { name: "按原输入复跑" }).count()).toBe(0);
    await workbench.getByRole("button", { name: "关闭结果" }).click();
    await qa.restartAgent();
    await page.getByRole("button", { name: "Workflow", exact: true }).click();
    await page.getByRole("tab", { name: "运行中心" }).click();
    await page.getByRole("button", { name: "按运行类型筛选" }).click();
    await page.getByRole("option", { name: "草稿试跑", exact: true }).click();
    await page.getByRole("button", { name: /合同审查.*草稿试跑/ }).click();
    const detail = page.getByRole("dialog", { name: "Workflow 运行详情" });
    await detail.getByText("等待重试", { exact: true }).waitFor();
    qa.fault.failReport = false;
    await detail.getByRole("button", { name: "重试此步骤" }).click();
    await detail.getByText(contractReport, { exact: false }).waitFor();
    expect(await readFile(qa.ledger, "utf8")).toBe("write_file:contract-30-days.txt\n");
  } finally { await cleanupFixture(cleanups); }
}, 60_000);


it.skipIf(!executable && process.env.ORBIT_WORKFLOW_RECOVERY_BROWSER !== "1")("Chrome 从原运行重试出货数字审校，保留翻译", async () => {
  const qa = await startContractRecoveryFixture({ shipment: true });
  const cleanups = [qa.close];
  try {
    const { origin, page } = await openWorkbench(qa.baseUrl, cleanups);
    await page.goto(`${origin}/studio`);
    await page.locator(".orbit-chat-prompt textarea").fill(`并行翻译出货通知并审校数量。${shipmentText}`);
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByRole("button", { name: "查看结果", exact: true }).click();
    const workbench = page.getByRole("dialog", { name: "运行详情", exact: true });
    const recovery = workbench.getByRole("region", { name: "并行分支恢复" });
    await recovery.getByRole("heading", { name: "数字审校执行失败" }).waitFor();
    await workbench.getByText(shipmentTranslation, { exact: false }).first().waitFor();
    await qa.restartAgent();
    await workbench.getByRole("button", { name: "关闭结果" }).click();
    await page.getByRole("button", { name: "Workflow", exact: true }).click();
    await page.getByRole("tab", { name: "运行中心" }).click();
    await page.getByRole("button", { name: "按运行类型筛选" }).click();
    await page.getByRole("option", { name: "草稿试跑", exact: true }).click();
    await page.getByRole("button", { name: /出货通知翻译与审校.*草稿试跑/ }).click();
    const center = page.getByRole("dialog", { name: "Workflow 运行详情" });
    await center.getByText("等待重试", { exact: true }).waitFor();
    qa.fault.failAudit = false;
    await center.getByRole("button", { name: "重试失败分支" }).click();
    await center.getByText(shipmentAudit, { exact: false }).first().waitFor();
    expect(qa.requests.filter(item => item.body.model === "extract")).toHaveLength(1);
    expect(qa.requests.filter(item => item.body.model === "analyze")).toHaveLength(2);
  } finally { await cleanupFixture(cleanups); }
}, 60_000);


it.skipIf(!executable && process.env.ORBIT_WORKFLOW_RECOVERY_BROWSER !== "1")("Chrome 在主对话核对失败，在运行中心用原外部回执交付报告", async () => {
  const archive = await startContractArchiveService();
  const cleanups = [archive.close];
  archive.faults.write = "error";
  archive.faults.lookup = "missing";
  try {
    const qa = await startContractRecoveryFixture({ externalArchiveUrl: archive.url });
    cleanups.push(qa.close);
    const { origin, page } = await openWorkbench(qa.baseUrl, cleanups);
    await page.goto(`${origin}/studio`);
    await page.locator(".orbit-chat-prompt textarea").fill(`归档合同到外部系统，再根据回执生成报告。${contractText}`);
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByRole("button", { name: "查看结果", exact: true }).click();
    const workbench = page.getByRole("dialog", { name: "运行详情", exact: true });
    await workbench.getByRole("button", { name: "核对外部记录" }).click();
    await workbench.getByText("外部系统暂未查到原归档记录。", { exact: true }).waitFor();
    expect(await workbench.getByRole("button", { name: "按原输入复跑" }).count()).toBe(0);
    const sessionId = await page.evaluate(() => sessionStorage.getItem("orbit:workbench-session"));
    const view = await qa.api<WorkbenchSessionView>(`/api/workbench/sessions/${sessionId}`);
    const id = view.resources.find(resource => resource.type === "run")!.id;
    await qa.restartAgent();
    await workbench.getByRole("button", { name: "关闭结果" }).click();
    await page.getByRole("button", { name: "Workflow", exact: true }).click();
    await page.getByRole("tab", { name: "运行中心" }).click();
    await page.getByRole("button", { name: "按运行类型筛选" }).click();
    await page.getByRole("option", { name: "草稿试跑", exact: true }).click();
    await page.getByRole("button", { name: new RegExp(id.slice(0, 8)) }).click();
    const center = page.getByRole("dialog", { name: "Workflow 运行详情" });
    await center.getByText("结果待核对", { exact: true }).waitFor();
    archive.faults.lookup = "committed";
    await center.getByRole("button", { name: "核对外部记录" }).click();
    await center.getByText(contractReport, { exact: false }).first().waitFor();
    const done = await qa.api<WorkflowRunSnapshot>(`/api/workflow-runs/${id}`);
    expect(done).toMatchObject({ id, status: "succeeded", nodeRuns: { ledger: { output: { result: { receipt: contractArchiveReceipt } } } } });
    expect(archive.writeKeys).toHaveLength(1);
    expect(archive.lookupKeys).toEqual([...archive.writeKeys, ...archive.writeKeys]);
    expect(await archive.count()).toBe(1);
  } finally { await cleanupFixture(cleanups); }
}, 60_000);

it.skipIf(!executable && process.env.ORBIT_WORKFLOW_RECOVERY_BROWSER !== "1")("Chrome 在主对话冷却期禁用模型重试，到期后继续原合同审查", async () => {
  const qa = await startContractRecoveryFixture({ modelFailure: true });
  const cleanups = [qa.close];
  qa.fault.analysisStatus = 429;
  qa.fault.analysisRetryAfter = "6";
  try {
    const { origin, page } = await openWorkbench(qa.baseUrl, cleanups);
    await page.goto(`${origin}/studio`);
    await page.locator(".orbit-chat-prompt textarea").fill(`请提取条款、审查账期风险并生成报告。合同原文：${contractText}`);
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByRole("button", { name: "查看结果", exact: true }).click();
    const workbench = page.getByRole("dialog", { name: "运行详情", exact: true });
    const recovery = workbench.getByRole("region", { name: "模型故障恢复" });
    const retry = recovery.getByRole("button", { name: "重试模型步骤" });
    await recovery.getByText("模型供应商暂时限流。", { exact: true }).waitFor();
    expect(await retry.isDisabled()).toBe(true);
    expect(await workbench.getByRole("button", { name: "按原输入复跑" }).count()).toBe(0);
    const sessionId = await page.evaluate(() => sessionStorage.getItem("orbit:workbench-session"));
    const view = await qa.api<WorkbenchSessionView>(`/api/workbench/sessions/${sessionId}`);
    const id = view.resources.find(resource => resource.type === "run")!.id;
    const before = await qa.api<WorkflowRunSnapshot>(`/api/workflow-runs/${id}`);
    await recovery.getByText("重试会从此步骤继续，并保留已完成的结果。", { exact: true }).waitFor();
    const calls = () => qa.requests.filter(item => item.body.model !== "driver").map(item => item.body.model);
    expect(calls()).toEqual(["extract", "analyze"]);
    qa.fault.analysisStatus = 200;
    await retry.click();
    await workbench.getByText(contractReport, { exact: false }).first().waitFor();
    const done = await qa.api<WorkflowRunSnapshot>(`/api/workflow-runs/${id}`);
    expect(done).toMatchObject({ id, nativeRunId: before.nativeRunId, status: "succeeded" });
    expect(calls()).toEqual(["extract", "analyze", "analyze", "report"]);
  } finally { await cleanupFixture(cleanups); }
}, 45_000);

it.skipIf(process.env.ORBIT_WORKFLOW_TRACE_LANGFUSE !== "1")("Chrome 通过原运行的两次 Trace 定位模型失败与恢复", async () => {
  const baseUrl = process.env.LANGFUSE_BASE_URL!;
  const projectId = process.env.LANGFUSE_PROJECT_ID!;
  const publicKey = process.env.LANGFUSE_PUBLIC_KEY!;
  const secretKey = process.env.LANGFUSE_SECRET_KEY!;
  if (!baseUrl || !projectId || !publicKey || !secretKey) throw new Error("缺少本地 Langfuse 验收配置。");
  const auth = "Basic " + Buffer.from(`${publicKey}:${secretKey}`).toString("base64");
  const qa = await startContractRecoveryFixture({ modelFailure: true, agentEnvironment: {
    LANGFUSE_BASE_URL: baseUrl, LANGFUSE_PROJECT_ID: projectId, LANGFUSE_PUBLIC_KEY: publicKey, LANGFUSE_SECRET_KEY: secretKey,
    AGENT_PRIVACY_OBSERVABILITY_MODE: "default",
  } });
  qa.fault.analysisStatus = 503;
  const cleanups = [qa.close];
  try {
    const { origin, page } = await openWorkbench(qa.baseUrl, cleanups);
    await page.goto(`${origin}/studio`);
    await page.locator(".orbit-chat-prompt textarea").fill(`请提取条款、审查风险并生成报告。${contractText}`);
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByRole("button", { name: "查看结果", exact: true }).click();
    const workbench = page.getByRole("dialog", { name: "运行详情", exact: true });
    await workbench.getByRole("button", { name: "重试模型步骤" }).waitFor();
    const sessionId = await page.evaluate(() => sessionStorage.getItem("orbit:workbench-session"));
    const view = await qa.api<WorkbenchSessionView>(`/api/workbench/sessions/${sessionId}`);
    const id = view.resources.find(item => item.type === "run")!.id;
    const path = `/api/workflow-runs/${id}`;
    const first = await qa.api<WorkflowRunSnapshot>(path);
    expect(first.traces).toMatchObject([{ kind: "start", traceId: expect.stringMatching(/^[a-f0-9]{32}$/) }]);
    const initialTrace = first.traces![0]!;
    const verifyExport = (traceId: string, models: string[], recoveryId?: string) => vi.waitFor(async () => {
      const url = new URL("/api/public/v2/observations", baseUrl);
      url.search = new URLSearchParams({ traceId, fields: "core,basic,io,metadata,usage", limit: "100" }).toString();
      const response = await fetch(url, { headers: { Authorization: auth } });
      expect(response.status).toBe(200);
      const { data: observations } = await response.json() as { data: Array<{
        traceId: string; isRootObservation: boolean; level: string; name: string; type: string;
        metadata?: Record<string, unknown>; usageDetails?: { total?: number };
      }> };
      const root = observations.find(entry => entry.isRootObservation && entry.name.startsWith("invoke_workflow "));
      expect(root).toMatchObject({ traceId, level: recoveryId ? "DEFAULT" : "ERROR", metadata: { orbitRunId: id } });
      expect(root?.metadata?.orbitRecoveryId).toBe(recoveryId);
      const generations = observations.filter(entry => entry.type === "GENERATION");
      expect(generations.map(entry => entry.name).sort()).toEqual(models.map(model => `chat ${model}`).sort());
      expect(generations.some(entry => (entry.usageDetails?.total ?? 0) > 0)).toBe(true);
      expect(observations.find(entry => entry.name === "workflow_step analyze")?.level).toBe(recoveryId ? "DEFAULT" : "ERROR");
      expect(JSON.stringify(observations)).not.toContain(contractText);
      expect(JSON.stringify(observations)).not.toContain(contractReport);
    }, { interval: 1_000, timeout: 30_000 });
    await verifyExport(initialTrace.traceId, ["extract", "analyze"]);
    await qa.restartAgent();
    expect((await qa.api<WorkflowRunSnapshot>(path)).traces).toEqual(first.traces);
    await workbench.getByRole("button", { name: "执行 Trace" }).click();
    const firstLink = workbench.getByRole("link", { name: "初次执行" });
    expect(await firstLink.getAttribute("href")).toBe(`${baseUrl}/project/${projectId}/traces/${initialTrace.traceId}`);
    qa.fault.analysisStatus = 200;
    await workbench.getByRole("button", { name: "重试模型步骤" }).click();
    await workbench.getByText(contractReport, { exact: false }).first().waitFor();
    const done = await qa.api<WorkflowRunSnapshot>(path);
    const recoveryId = first.waiting!.recovery!.id;
    expect(done).toMatchObject({ id, status: "succeeded", traces: [initialTrace,
      { kind: "recovery", traceId: expect.stringMatching(/^[a-f0-9]{32}$/), recoveryId }] });
    const resumedTrace = done.traces![1]!;
    expect(resumedTrace.traceId).not.toBe(initialTrace.traceId);
    const repeated = await qa.api<WorkflowRunSnapshot>(`${path}/recover`, { recoveryId });
    expect(repeated.traces).toEqual(done.traces);
    await verifyExport(resumedTrace.traceId, ["analyze", "report"], recoveryId);
    await workbench.getByRole("button", { name: "关闭结果" }).click();
    await page.getByRole("button", { name: "Workflow", exact: true }).click();
    await page.getByRole("tab", { name: "运行中心" }).click();
    await page.getByRole("button", { name: "按运行类型筛选" }).click();
    await page.getByRole("option", { name: "草稿试跑", exact: true }).click();
    await page.getByRole("button", { name: new RegExp(id.slice(0, 8)) }).click();
    const center = page.getByRole("dialog", { name: "Workflow 运行详情" });
    await center.getByRole("button", { name: "执行 Trace" }).click();
    expect(await center.getByRole("link", { name: "恢复执行" }).getAttribute("href"))
      .toBe(`${baseUrl}/project/${projectId}/traces/${resumedTrace.traceId}`);
  } finally { await cleanupFixture(cleanups); }
}, 95_000);
