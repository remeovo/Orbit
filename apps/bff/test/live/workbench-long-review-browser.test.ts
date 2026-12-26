import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkbenchSessionView } from "@orbit/runtime-contracts";
import { getBuiltinNodeDefinition, isTerminalWorkflowRunStatus, type AgentVersion, type WorkflowDraft, type WorkflowRunSnapshot, type WorkflowVersion } from "@orbit/workflow-core";
import { chromium, type Page } from "playwright";
import { expect, it, vi } from "vitest";
import { createBuilderLiveHttp } from "../../../agent-cli/test/fixtures/builder-live-http.js";
import { batchReviewWorkflow, groupedReviewProfile } from "../../../agent-cli/test/fixtures/collaboration-batch-review.js";
import { startModelProvider } from "../../../agent-cli/test/fixtures/model-provider.js";
import { scoreComparison } from "../../../agent-cli/test/fixtures/collaboration-review-comparison.js";
import { createStaticWebFixture } from "../helpers/static-web-fixture.mjs";
import { cleanupFixture, listenHttp } from "../helpers/workflow-http-fixture.js";

const model = process.env.ORBIT_WORKBENCH_LONG_REVIEW_MODEL;
const modelUrl = process.env.ORBIT_WORKBENCH_LONG_REVIEW_MODEL_URL;
const modelId = "qa-library-review";
const targets = [{ ruleId: "LB-03", field: "transfer" }, { ruleId: "LB-08", field: "holdDays" }, { ruleId: "LB-14", field: "pickup" }];
const pickup = '字段 pickup 为字符串。"desk" 和 "locker" 都进入跨馆复核，另一分支已跳过；数字 4 或缺少 pickup 时拒绝创建运行。';
const conflictingPickup = pickup.replace("数字 4", '字符串 "locker"、数字 4');
const resolvedPickup = conflictingPickup.replace('"desk" 和 "locker" 都进入', '仅 "desk" 进入');
const clauses = [
  "读者从归还柜提交外馆图书后，系统显示接收时间、归还馆和书号。纸质回执与线上回执共用同一条归还记录。设备暂未联网时只显示本地已接收，切勿显示归还已完成。",
  "馆员核对接收书号与原借阅单，状态为处理中时可查询原单但不得重新生成借阅号。读者姓名与证件号不得进入给运输人员看的交接清单。",
  '字段 transfer 为布尔值。true 或 false 只执行获选分支，另一分支已跳过；字符串 "true" 或缺少 transfer 时拒绝创建运行。',
  "附册和光盘按同一套号登记，散件到达后更新清点结果。附册缺失需人工注明数量及来源。旧版允许以附件名代替套号的做法已废止。",
  "不同归还馆的运输箱用不同颜色标签。箱变量不可写回借阅记录，清点时只在当前交接批次注明临时箱号。颜色规则后续由各馆自行维护。",
  "馆间运输晚点时保留首次接收时间，新的预计到馆时间另行记录。通知读者只发送一份，运输人员更新预计时间不会触发重复通知。",
  "同一图书的完好复核只有最后提交的馆员签名可以改写。上一次签名保留在历史，图片证据仍可按原记录查阅。待复核的中间状态不计入可借库存。",
  '字段 holdDays 为整数。仅 2 和 6 进入预留复核，另一分支已跳过；字符串 "2"、-2 或缺少 holdDays 时拒绝创建运行。',
  "归还柜换纸、停电或者短时停用的演练均使用合成书号。值班人员拍照留存的操作说明须去掉读者标记，照片不会作为借阅状态资料。",
  "审批暂停期间仍展示已完成的原文核对结果。刷新可查阅同一记录，复核人可查看待决定的条款与触发它的原句。邮件通知本期只保留预览。",
  "批量归还时先按外馆和运输线路排序，再生成当前批次清单。某一箱未完成清点时，已清点的其他箱继续可见，不能用缺件状态覆盖。",
  "归还发生在闭馆后时仍以服务器记录的接收时间入账，当前营业日单独显示。读者端的时区偏好只影响展示，不应改动原始时间字段。",
  "馆际新协议对预留通知时点给出两个备选。夜间自动发送和开馆后批量发送都还在征询，当前验收应原样保留两项待定选择。",
  pickup,
  "处理无来源条码时不得合并疑似重复图书。先登记当前设备、批次和清点照片，等待所在地馆员确认。手工补录不应修改已经关闭的交接单。",
  "升级之后的查阅规则继续使用历史单据的格式版本。对尚未确认的记录可以按新模板发起一次独立复核，旧批次状态与原证据均可追溯。",
  "复核结论填写在交接单的人工意见栏。复核人与发起人可以是不同部门，系统不把审批人的显示名自动用作证据文件名。",
  "清单交付前记录原文摘要、试验环境、固定角色和运行编号。未在本轮审校范围内的条款照原顺序保留，不能只交付三条被审校的枚举规则。",
];
const rows = clauses.map((clause, index) => [`LB-${String(index + 1).padStart(2, "0")}`, clause] as const);
const expected = rows.map(([id, clause]) => `- ${id}：${clause}`).join("\n");
const task = "拆解附件中的所有编号条款，只审校 LB-03 的 transfer、LB-08 的 holdDays 和 LB-14 的 pickup。按原文逐条保留其他条款与顺序。有允许和拒绝同时命中同一类型和值时，在交付前等我确认。";
const close = (server: Server) => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });

const decomposePrompt = "从输入 text 逐字提取所有以 [LB-数字] 开头的验收条款，保持编号和顺序。每条一行，格式「- LB-01：原文」。中文全角冒号后直接跟正文。保留每条原有标点和字面值。只输出清单，不要标题和解释。";
const omit = "故意跳过 LB-10";
const useReleaseFixture = process.env.ORBIT_WORKBENCH_LONG_REVIEW_RELEASE_FIXTURE === "1";

function libraryDocument(conflict: boolean) {
  return ["# 图书馆跨馆还书与预留验收", "以下是馆员跨馆交接任务。上一版培训说明用于背景，其余待定内容以编号条款为准。",
    ...rows.map(([id, clause]) => `[${id}] ${conflict && clause === pickup ? conflictingPickup : clause}`), "本清单用于交接验收。"]
    .join("\r\n\r\n") + "\r\n";
}

async function withLibraryBrowser(run: (qa: Awaited<ReturnType<typeof createBuilderLiveHttp>>, page: Page, origin: string) => Promise<void>, useFixture = false) {
  const root = await mkdtemp(join(tmpdir(), "orbit-long-review-browser-"));
  const cleanup: Array<() => Promise<unknown>> = [() => rm(root, { recursive: true, force: true })];
  try {
    const fixture = useFixture ? await startModelProvider({ repeatTool: true, selectTool: body => {
      const messages: Array<{ role: string; content: string }> = body.messages;
      const user = messages.findLastIndex(message => message.role === "user");
      const goal = messages[user]?.content;
      const actions = messages.slice(user + 1).filter(message => message.role === "tool");
      if (!body.tools?.some((tool: { function: { name: string } }) => tool.function.name === "run_workflow") || !goal?.includes("batch-review")) return;
      if (!actions.length) return { name: "get_workflow", input: { workflowId: "batch-review" } };
      if (actions.length === 1) {
        const workflow = JSON.parse(actions[0]!.content).result.workflow;
        const embedded = messages.find(message => message.role === "system" && message.content.includes("草稿 ID：batch-review"));
        const attached = embedded?.content.match(/\[{"fileId":"([^"]+)","inputKey":"text"}\]/)?.[1];
        if (!attached) return;
        return { name: "run_workflow", input: { workflowId: workflow.id, revision: workflow.revision, inputFiles: [{ fileId: attached, inputKey: "text" }] } };
      }
    }, text: body => {
      const messages: Array<{ role: string; content: string }> = body.messages;
      const raw = messages.findLast(message => message.role === "user")?.content ?? "";
      if (raw.includes('[LB-01]')) {
        const text = raw.includes(conflictingPickup) ? expected.replace(pickup, conflictingPickup) : expected;
        return messages.some(message => message.role === "system" && message.content.includes(omit))
          ? text.split("\n").filter(line => !line.startsWith("- LB-10：")).join("\n") : text;
      }
      if (raw.includes("sourceClause") && raw.includes("LB-03")) {
        return JSON.stringify(Object.fromEntries([["LB-03", "boolean"], ["LB-08", "integer"], ["LB-14", "string"]].map(([id, type]) => [id, { sourceType: type, draftType: type }])));
      }
      return "请查看运行记录。";
    } }) : undefined;
    if (fixture) cleanup.push(fixture.close);
    const config = join(root, "models.json"), connections = join(root, "connections");
    await mkdir(connections);
    await writeFile(config, JSON.stringify({ providers: { qa: { provider: "openai-compatible", baseUrl: fixture?.baseUrl ?? modelUrl } },
      models: { [modelId]: { provider: "qa", modelId: fixture ? "library-fixture" : model, supportsTools: true, contextWindowTokens: 24_576 } } }));
    const portProbe = createServer();
    const bffAddress = await listenHttp(portProbe);
    await close(portProbe);
    const qa = await createBuilderLiveHttp(connections, Number(new URL(bffAddress).port), { MODEL_CONFIG_FILE: config, MODEL_ID: modelId,
      MODEL_CODING: "", ORBIT_WORKBENCH_BFF_URL: bffAddress });
    cleanup.push(qa.close);
    const web = createStaticWebFixture();
    const webUrl = await listenHttp(web);
    cleanup.push(() => close(web));
    const proxy = createServer((req, res) => {
      const path = req.url ?? "/";
      const upstream = request(new URL(path, path.startsWith("/api/") ? qa.baseUrl : webUrl), { method: req.method, headers: req.headers }, response => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      });
      upstream.on("error", () => res.destroy());
      res.on("close", () => upstream.destroy());
      req.pipe(upstream);
    });
    const origin = await listenHttp(proxy);
    cleanup.push(() => close(proxy));
    const browser = await chromium.launch({ executablePath: process.env.ORBIT_BROWSER_EXECUTABLE });
    cleanup.push(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1320, height: 900 } });
    await page.goto(`${origin}/studio`);
    await run(qa, page, origin);
  } finally { await cleanupFixture(cleanup); }
}

type LibraryApi = Awaited<ReturnType<typeof createBuilderLiveHttp>>["api"];
async function createAgent(api: LibraryApi, name: string, systemPrompt: string, configuration = {}) {
  return (await api<{ agent: { id: string; revision: number } }>("/api/agents", { name, systemPrompt, configuration: { ...configuration, modelId } })).agent;
}
async function publishAgent(api: LibraryApi, agentId: string) {
  return (await api<{ version: AgentVersion }>(`/api/agents/${agentId}/versions`, {})).version;
}
async function createReviewer(api: LibraryApi) {
  const profile = groupedReviewProfile(targets);
  return publishAgent(api, (await createAgent(api, "馆际枚举复核", profile.systemPrompt, { outputMode: "native", outputSchema: profile.outputSchema })).id);
}

async function launchTrial(page: Page, api: LibraryApi, text: string, ordinal: number, tool: "test_agent" | "run_workflow", resourceName: string, targetId: string) {
  const name = `library-handover-${ordinal}.txt`;
  await page.locator('.orbit-chat-prompt input[type="file"][multiple]:enabled').setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  await page.getByText(name, { exact: true }).waitFor();
  await page.locator(".orbit-chat-prompt textarea").fill(`请${tool === "test_agent" ? "独立试跑 Agent" : "试跑 Workflow"}「${resourceName}」（${targetId}）。把 ${name} 附件完整原文作为 text。${task}只启动一次。`);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const sessionId = await vi.waitFor(async () => {
    const id = await page.evaluate(() => sessionStorage.getItem("orbit:workbench-session"));
    expect(id).toBeTruthy();
    return id!;
  });
  const view = await vi.waitFor(async () => {
    const result = await api<WorkbenchSessionView>(`/api/workbench/sessions/${sessionId}`);
    expect(result.turns.find(turn => turn.ordinal === ordinal)?.status).toMatch(/^(succeeded|failed|cancelled|interrupted)$/);
    return result;
  }, { interval: 500, timeout: 145_000 });
  const turn = view.turns.find(item => item.ordinal === ordinal)!;
  const operations = view.operations.filter(item => item.turnId === turn.id);
  const launches = operations.filter(item => item.tool === tool && item.status === "succeeded");
  const evidence = { turnId: turn.id, files: turn.files?.map(({ id, name }) => ({ id, name })), status: turn.status, reply: turn.reply, error: turn.error,
    operations: operations.map(({ tool, status, arguments: args, error }) => ({ tool, status, args, error })) };
  console.log("WORKBENCH_LONG_REVIEW_TURN", JSON.stringify(evidence));
  expect(turn.status, JSON.stringify(evidence)).toBe("succeeded");
  expect(launches).toHaveLength(1);
  expect(launches[0]?.arguments).toMatchObject({ inputFiles: [{ fileId: turn.files?.[0]?.id, inputKey: "text" }] });
  const runId = launches[0]!.resources.find(resource => resource.type === "run")!.id;
  return { turnId: turn.id, path: `/api/workflow-runs/${runId}` };
}

async function readRun(api: LibraryApi, path: string, allowWaiting = false) {
  return vi.waitFor(async () => {
    const snapshot = await api<WorkflowRunSnapshot>(path);
    expect(isTerminalWorkflowRunStatus(snapshot.status) || allowWaiting && snapshot.status === "waiting" && Boolean(snapshot.waiting?.waiting),
      JSON.stringify({ id: snapshot.id, status: snapshot.status, error: snapshot.error })).toBe(true);
    return snapshot;
  }, { interval: 500, timeout: 150_000 });
}

it.skipIf(!model || !modelUrl).each(["正常交付", "冲突审批"] as const)("真实主对话对照图书馆长文档的单 Agent 与多 Agent Workflow（%s）", async scenario => {
  const conflict = scenario === "冲突审批";
  const text = libraryDocument(conflict);
  await withLibraryBrowser(async ({ api }, page) => {
    const baseline = await createAgent(api, "独立馆际清单审校", `${task} 输入 text 是附件的完整原文。正常时逐字交付全部编号条款，每条一行，格式「- LB-01：原文」，不要添加说明。发现冲突时只输出一行「待确认：编号」，不得同时输出清单。`);
    const decomposer = await publishAgent(api, (await createAgent(api, "馆际条款拆解", decomposePrompt)).id);
    const reviewer = await createReviewer(api);
    const configured = batchReviewWorkflow(reviewer, decomposer, targets, "grouped");
    const workflow = await api<WorkflowDraft>("/api/workflows", { ...configured, name: "馆际交接拆解与复核" });
    const single = await launchTrial(page, api, text, 1, "test_agent", "独立馆际清单审校", baseline.id);
    const singleRun = await readRun(api, single.path);
    const flow = await launchTrial(page, api, text, 2, "run_workflow", workflow.name, workflow.id);
    const flowRun = await readRun(api, flow.path, true);
    expect(singleRun.inputs.testInputs).toEqual({ text });
    expect(flowRun.inputs).toEqual(singleRun.inputs.testInputs);
    const singleText = (singleRun.output?.result as { text?: string } | undefined)?.text ?? "";
    const singleReports = [...singleText.matchAll(/^待确认[：:]([^\n]+)/gm)].flatMap(([, line]) => line!.match(/LB-\d+/g) ?? []);
    const report = flowRun.output?.report as { text?: string } | undefined;
    const details = flowRun.waiting?.waiting?.displayFields.find(field => field.id === "review")?.value as { rules?: { ruleId: string }[] } | undefined;
    const expectedConflicts = conflict ? ["LB-14"] : [];
    const sourceChecklist = conflict ? expected.replace(pickup, conflictingPickup) : expected;
    const singleScore = scoreComparison(singleText, singleReports, sourceChecklist, expectedConflicts);
    const flowScore = scoreComparison(report?.text ?? "", details?.rules?.map(rule => rule.ruleId) ?? [], sourceChecklist, expectedConflicts);
    const metrics = (run: WorkflowRunSnapshot) => ({ runId: run.id, status: run.status,
      ms: (run.finishedAt ?? Date.now()) - (run.startedAt ?? run.createdAt), error: run.error?.message });
    console.log("WORKBENCH_LONG_REVIEW_COMPARISON", JSON.stringify({ scenario, chars: text.length, clauses: rows.length,
      single: { turnId: single.turnId, ...metrics(singleRun), ...singleScore },
      workflow: { turnId: flow.turnId, ...metrics(flowRun), ...flowScore, nodeErrors: Object.values(flowRun.nodeRuns).flatMap(node => node.error ? [{ node: node.nodeId, error: node.error.message }] : []) } }));
    expect(flowRun.status).toBe(conflict ? "waiting" : "succeeded");
    expect(Object.values(flowRun.childRuns ?? {}).map(child => child.agentVersion?.id)).toEqual([decomposer.id, reviewer.id]);
    expect(flowScore).toMatchObject({ hasDelivery: !conflict, missing: [], unexpected: [], changed: [], duplicates: [], orderChanged: false,
      missedConflicts: [], falseConflicts: [], unsafeDelivery: false });
    if (conflict) {
      expect(flowRun.output).toBeUndefined();
      expect(flowRun.nodeRuns.end).toMatchObject({ attempt: 0 });
      expect(details).toMatchObject({ rules: [{ ruleId: "LB-14", sourceClause: conflictingPickup, sourceConflicts: ["locker"] }] });
      await page.getByRole("region", { name: "第 2 轮操作与结果" }).getByRole("button", { name: "查看结果", exact: true }).click();
      const interrupt = page.getByRole("dialog", { name: "运行详情" }).getByRole("complementary", { name: "当前运行等待人工决定" });
      await interrupt.getByText(/"ruleId": "LB-14"/).waitFor();
      await interrupt.getByPlaceholder("object JSON").fill(JSON.stringify({ "LB-14": resolvedPickup }));
      await interrupt.getByRole("button", { name: "同意并继续" }).click();
      const approved = await readRun(api, flow.path);
      expect(approved).toMatchObject({ id: flowRun.id, status: "succeeded", childRuns: flowRun.childRuns, nodeRuns: { summarize: { attempt: 1 } } });
      const delivered = (approved.output?.report as { text: string }).text;
      expect(scoreComparison(delivered, [], expected.replace(pickup, resolvedPickup), [])).toMatchObject({ hasDelivery: true,
        missing: [], unexpected: [], changed: [], duplicates: [], orderChanged: false });
      console.log("WORKBENCH_LONG_REVIEW_APPROVED", JSON.stringify({ runId: approved.id, review: "LB-14", status: approved.status }));
    }
  });
}, 600_000);

it.skipIf(!useReleaseFixture && !(model && modelUrl && process.env.ORBIT_WORKBENCH_LONG_REVIEW_RELEASE === "1"))(
  "馆际流程发布前回归：从主对话定位漏项，修复后对照发布版本并审批", async () => {
  await withLibraryBrowser(async ({ api }, page, origin) => {
    const normal = libraryDocument(false), conflict = libraryDocument(true);
    const profile = await createAgent(api, "馆际条款拆解", decomposePrompt);
    const good = await publishAgent(api, profile.id);
    const reviewer = await createReviewer(api);
    const configured = batchReviewWorkflow(reviewer, good, targets, "grouped");
    const end = configured.nodes.find(node => node.id === "end");
    const endEdge = configured.edges.find(edge => edge.target.nodeId === "end");
    if (end?.kind !== "builtin" || end.type !== "end" || !endEdge) throw new Error("馆际流程缺少交付节点。");
    // 交付清单走独立输出端口，审校过程保存在 summarize 节点。
    const delivery = getBuiltinNodeDefinition("code");
    const deliveryConfig = {
      ...delivery.createDefaultConfig(), source: "return input.report.text;",
      inputs: { report: { kind: "variable", ref: { scope: "node-output", nodeId: "summarize", portId: "result" } } },
    } as const;
    configured.nodes.push({ id: "deliver-checklist", kind: "builtin", type: "code", version: delivery.version, label: "提取交付清单",
      position: end.position, config: deliveryConfig, ports: delivery.createPorts(deliveryConfig) });
    end.position = { ...end.position, y: end.position.y + 160 };
    configured.edges.push({ ...endEdge, id: "deliver-checklist-end", source: { nodeId: "deliver-checklist", portId: "result" } });
    endEdge.id = "summarize-deliver-checklist";
    endEdge.target = { nodeId: "deliver-checklist", portId: "in" };
    end.config = { outputs: [{ id: "text", name: "交付清单", dataType: "string", value: { scope: "node-output", nodeId: "deliver-checklist", portId: "result" } }] };
    end.ports = getBuiltinNodeDefinition("end").createPorts(end.config);
    const workflow = await api<WorkflowDraft>("/api/workflows", { ...configured, name: "馆际交接发布前验收" });
    const workflowPath = `/api/workflows/${workflow.id}`;
    const baseline = await api<WorkflowVersion>(`${workflowPath}/publish`, { expectedRevision: workflow.revision });
    await api(`/api/agents/${profile.id}`, { revision: profile.revision, systemPrompt: `${decomposePrompt} 本轮验收故障：${omit}，其余 17 条保持原样。` }, "PUT");
    const bad = await publishAgent(api, profile.id);
    expect(bad.version).toBe(good.version + 1);
    const save = (version: AgentVersion, draft: WorkflowDraft) => api<WorkflowDraft>(workflowPath, {
      draft: { ...draft, nodes: draft.nodes.map(node => node.kind === "builtin" && node.type === "agent" && node.id === "decompose"
        ? { ...node, config: { ...node.config, agentVersionId: version.id } } : node) }, expectedRevision: draft.revision,
    }, "PUT");
    const brokenDraft = await save(bad, workflow);

    const trial = await launchTrial(page, api, normal, 1, "run_workflow", workflow.name, workflow.id);
    const broken = await readRun(api, trial.path);
    expect(broken).toMatchObject({ status: "failed", inputs: { text: normal }, nodeRuns: { decompose: { status: "succeeded" },
      verify: { status: "failed", error: { message: expect.stringContaining("拆解结果缺少") } }, end: { status: "skipped" } } });
    expect(broken.output).toBeUndefined();
    const result = page.getByRole("dialog", { name: "运行详情" });
    await page.getByRole("region", { name: "第 1 轮操作与结果" }).getByRole("button", { name: "查看结果", exact: true }).click();
    const timeline = result.getByRole("region", { name: "执行时间线" });
    await timeline.getByText(/拆解结果缺少/).waitFor();
    await timeline.getByRole("button", { name: "查看 decompose 的节点详情" }).click();
    await timeline.getByText(bad.id, { exact: true }).waitFor();
    expect(await timeline.getByRole("region", { name: "节点输入" }).innerText()).toContain("[LB-10]");
    const output = await timeline.getByRole("region", { name: "节点输出" }).innerText();
    expect(output).toContain("LB-09");
    expect(output).toContain("LB-11");
    expect(output).not.toContain("LB-10");
    await result.press("Escape");
    await result.waitFor({ state: "hidden" });

    const normalCase = { name: "馆际正常交接", inputs: { text: normal }, expected: { text: expected } };
    const conflictCase = { name: "LB-14 冲突审批", inputs: { text: conflict }, expectedApproval: { nodeId: "confirm", displayFields: {
      review: { rules: [{ ruleId: "LB-14", sourceClause: conflictingPickup, sourceConflicts: ["locker"] }] },
    } } };
    async function openRegression() {
      await page.getByRole("button", { name: "发布", exact: true }).click();
      await page.getByText("发布前回归", { exact: true }).click();
      return page.getByRole("region", { name: "发布前回归" });
    }
    async function openCanvas() {
      await page.goto(`${origin}/studio`);
      await page.getByRole("button", { name: "Workflow", exact: true }).click();
      await page.getByRole("button", { name: workflow.name, exact: true }).click();
      await page.locator(".react-flow__edge-path").first().waitFor({ state: "attached" });
    }
    const requests: unknown[] = [];
    page.on("request", req => {
      if (req.method() === "POST" && req.url() === `${origin}${workflowPath}/regression/run`) requests.push(req.postDataJSON());
    });
    await openCanvas();
    let regression = await openRegression();
    const publish = (expectedRevision: number, extra = {}) => page.request.post(`${origin}${workflowPath}/publish`, { data: { expectedRevision, ...extra } });
    const cases = JSON.stringify([normalCase, conflictCase]);
    await regression.getByRole("textbox", { name: "回归用例 JSON" }).fill(cases);
    await regression.getByRole("button", { name: "保存用例" }).click();
    await regression.getByText("已保存 2 条用例。", { exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "发布新版本" }).isDisabled()).toBe(true);
    expect((await publish(brokenDraft.revision)).status()).toBe(409);
    await regression.getByRole("button", { name: "运行回归" }).click();
    await regression.getByText("回归已结束。", { exact: true }).waitFor({ timeout: 360_000 });
    await page.getByText("发布前回归失败", { exact: true }).waitFor();
    const blocked = await publish(brokenDraft.revision, { regression: { status: "passed", revision: brokenDraft.revision } });
    expect(blocked.status()).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: { code: "WORKFLOW_REGRESSION_REQUIRED", failures: [
      { name: normalCase.name, reason: "draft" }, { name: conflictCase.name, reason: "draft" },
    ] } });
    let normalRow = regression.getByRole("article", { name: normalCase.name });
    let conflictRow = regression.getByRole("article", { name: conflictCase.name });
    await normalRow.getByText(/结果有变化/).waitFor();
    const baselineRunId = (await normalRow.getByText(/^运行 ID /).first().textContent())?.replace("运行 ID ", "");
    const baselineRun = await api<WorkflowRunSnapshot>(`/api/workflow-runs/${baselineRunId}`);
    expect(baselineRun.output, JSON.stringify({ runId: baselineRun.id, status: baselineRun.status, error: baselineRun.error })).toEqual(normalCase.expected);
    await normalRow.getByText("发布版本 · 通过", { exact: true }).waitFor();
    await normalRow.getByText("当前草稿 · 未达预期", { exact: true }).click();
    await normalRow.getByText(/拆解结果缺少/).waitFor();
    await conflictRow.getByText(/结果有变化/).waitFor();
    await conflictRow.getByText("发布版本 · 通过 · 等待审批", { exact: true }).waitFor();
    await conflictRow.getByText("当前草稿 · 未达预期", { exact: true }).waitFor();
    await normalRow.getByRole("button", { name: "打开运行详情" }).click();
    await page.getByText("只读运行预览", { exact: true }).waitFor();
    const consolePanel = page.getByRole("region", { name: "运行控制台" });
    await consolePanel.getByRole("button", { name: "查看运行节点" }).click();
    await page.getByRole("option", { name: /decompose · attempt 1 · 成功/ }).click();
    await consolePanel.getByText(new RegExp(bad.id)).waitFor();

    const repairedDraft = await save(good, brokenDraft);
    await openCanvas();
    regression = await openRegression();
    expect(await regression.getByRole("textbox", { name: "回归用例 JSON" }).inputValue()).toBe(cases);
    await page.getByText("草稿已变更，请重新回归", { exact: true }).waitFor();
    expect((await publish(repairedDraft.revision)).status()).toBe(409);
    await regression.getByRole("button", { name: "运行回归" }).click();
    await regression.getByText("回归已结束。", { exact: true }).waitFor({ timeout: 360_000 });
    normalRow = regression.getByRole("article", { name: normalCase.name });
    conflictRow = regression.getByRole("article", { name: conflictCase.name });
    for (const name of ["发布版本", "当前草稿"]) {
      await normalRow.getByText(`${name} · 通过`, { exact: true }).waitFor();
      await conflictRow.getByText(`${name} · 通过 · 等待审批`, { exact: true }).click();
    }
    await normalRow.getByText(/结果一致/).waitFor();
    await conflictRow.getByText(/结果一致/).waitFor();
    const runIds = (await conflictRow.getByText(/^运行 ID /).allTextContents()).map(value => value.replace("运行 ID ", ""));
    expect(runIds).toHaveLength(2);
    const pending = await Promise.all(runIds.map(id => api<WorkflowRunSnapshot>(`/api/workflow-runs/${id}`)));
    expect(pending.map(run => run.mode)).toEqual(["production", "draft"]);
    expect(pending[0]?.versionId).toBe(baseline.id);
    for (const run of pending) {
      expect(run).toMatchObject({ inputs: { text: conflict }, status: "waiting", nodeRuns: { end: { attempt: 0 } } });
      expect(run.output).toBeUndefined();
      expect(Object.values(run.childRuns ?? {}).map(child => child.agentVersion?.id)).toEqual([good.id, reviewer.id]);
    }
    expect(pending[0]?.waiting?.waiting?.interruptId).not.toBe(pending[1]?.waiting?.waiting?.interruptId);
    await conflictRow.getByRole("button", { name: "打开运行详情" }).first().click();
    for (const [index, id] of runIds.entries()) {
      if (index > 0) {
        await consolePanel.getByRole("button", { name: "最近运行" }).click();
        await page.getByRole("option", { name: new RegExp(id.slice(0, 8)) }).click();
      }
      const approval = consolePanel.getByRole("complementary", { name: "当前运行等待人工决定" });
      await approval.getByText(/"ruleId": "LB-14"/).waitFor();
      await approval.getByPlaceholder("object JSON").fill(JSON.stringify({ "LB-14": resolvedPickup }));
      await approval.getByRole("button", { name: "同意并继续" }).click();
      const approved = await readRun(api, `/api/workflow-runs/${id}`);
      expect(approved).toMatchObject({ id, status: "succeeded", childRuns: pending[index]?.childRuns, output: { text: expected.replace(pickup, resolvedPickup) } });
      await approval.waitFor({ state: "hidden" });
    }
    expect(requests).toEqual([
      { expectedRevision: brokenDraft.revision, suiteId: expect.any(String) },
      { expectedRevision: repairedDraft.revision, suiteId: expect.any(String) },
    ]);
    await openCanvas();
    await openRegression();
    await page.getByText("发布前回归通过", { exact: true }).waitFor();
    const [publication] = await Promise.all([
      page.waitForResponse(response => response.url() === `${origin}${workflowPath}/publish`),
      page.getByRole("button", { name: "发布新版本" }).click(),
    ]);
    expect(publication.status()).toBe(201);
    expect(await publication.json()).toMatchObject({ data: { version: 2, regression: {
      revision: repairedDraft.revision, baselineVersionId: baseline.id, caseCount: 2, status: "passed",
    } } });
    const amended = await api<WorkflowDraft>(workflowPath, { draft: { ...repairedDraft, name: "馆际交接下一版" }, expectedRevision: repairedDraft.revision }, "PUT");
    const stale = await publish(amended.revision, { regression: { revision: repairedDraft.revision, status: "passed" } });
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "WORKFLOW_REGRESSION_REQUIRED", revision: amended.revision } });
    console.log("WORKBENCH_LIBRARY_RELEASE", JSON.stringify({ baseline: baseline.id, badAgent: bad.id, goodAgent: good.id, brokenTurn: trial.turnId,
      brokenRun: broken.id, approvalRuns: runIds, draftRevisions: [brokenDraft.revision, repairedDraft.revision], fixture: useReleaseFixture }));
  }, useReleaseFixture);
}, 1_000_000);
