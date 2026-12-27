import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { desktopHost } from "../src/endpoint.mjs";
import { verifyWorkbenchSearch } from "./workbench-search-smoke.mjs";
import { verifyDesktopDiagnostics } from "./diagnostics.mjs";

const executablePath = fileURLToPath(new URL(`../dist/Orbit-darwin-${process.arch}/Orbit.app/Contents/MacOS/Orbit`, import.meta.url));
const profile = await mkdtemp(join(tmpdir(), "orbit-desktop-smoke-"));
const prompt = "桌面版历史验收";
const reply = "Orbit 桌面工作台已收到消息";
const legacyPrompt = "从磁盘恢复后继续普通 Agent 对话";
const legacyReply = "普通 Agent 对话继续成功";
let calls = 0;
const provider = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    req.resume();
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks));
  const toolResult = request.messages.find(message => message.role === "tool");
  const toolName = "list_models";
  const delta = calls === 0
    ? { role: "assistant", tool_calls: [{ id: "desktop-model-list", index: 0, type: "function", function: { name: toolName, arguments: "{}" } }] }
    : { role: "assistant", content: toolResult?.content?.includes("orbit-desktop-smoke") ? reply : "缺少工作台工具结果" };
  calls++;
  if (!request.stream) {
    const legacy = request.messages.some(message => message.role === "user" && message.content === legacyPrompt);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ id: "desktop-legacy-chat", object: "chat.completion", model: request.model, created: 1,
      choices: [{ index: 0, message: { role: "assistant", content: legacy ? legacyReply : "缺少普通 Agent 请求" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
    }));
    return;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const choice of [
    { delta, finish_reason: null },
    { delta: {}, finish_reason: delta.tool_calls ? "tool_calls" : "stop" },
  ]) res.write(`data: ${JSON.stringify({
    id: "orbit-desktop-smoke", object: "chat.completion.chunk", created: 1,
    model: "orbit-desktop-smoke", choices: [{ index: 0, ...choice }],
  })}\n\n`);
  res.end("data: [DONE]\n\n");
});
provider.listen(0, desktopHost);
await once(provider, "listening");
const env = {
  ...process.env, PATH: "/usr/bin:/bin", MODEL_ID: "orbit-desktop-smoke", MODEL_CONFIG_FILE: "", MODEL_PROVIDER: "",
  OPENAI_API_KEY: "test-only", OPENAI_BASE_URL: `http://${desktopHost}:${provider.address().port}/v1`,
};
const legacySession = {
  id: "legacy-chat", createdAt: 1, updatedAt: 2, busy: false, rounds: 1,
  history: [{ role: "user", content: "旧版普通 Agent 会话" }, { role: "assistant", content: "旧会话正文".repeat(1000) }],
};

async function verifyLegacySession(page) {
  const { list, detail } = await page.evaluate(async id => {
    const list = await fetch("/api/sessions").then(response => response.json());
    const detail = await fetch(`/api/sessions/${id}/transcript`).then(response => response.json());
    return { list, detail };
  }, legacySession.id);
  assert.equal(list.ok, true);
  const summary = list.sessions.find(session => session.id === legacySession.id);
  assert.equal(summary?.title, legacySession.history[0].content);
  assert.equal(summary?.messageCount, legacySession.history.length);
  assert.equal(summary?.messages, undefined);
  assert.equal(detail.ok, true);
  assert.deepEqual(detail.session.messages, legacySession.history);
}

let app;
try {
  const legacyLog = Buffer.alloc(5 * 1024 * 1024 + 1, "a");
  await writeFile(join(profile, "services.log"), legacyLog);
  const sessions = join(profile, "workspace", ".sessions");
  await mkdir(sessions, { recursive: true });
  await writeFile(join(sessions, `session_${legacySession.id}.json`), JSON.stringify(legacySession));
  const duplicateSession = { ...legacySession, id: "duplicate-search-chat", createdAt: 3, updatedAt: 1,
    agent: { id: "search-agent", name: "桌面验收助手", skills: [] },
    history: [legacySession.history[0], { role: "assistant", content: "同名会话的验收回复" }],
  };
  await writeFile(join(sessions, `session_${duplicateSession.id}.json`), JSON.stringify(duplicateSession));
  const started = performance.now();
  app = await electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], env, timeout: 30_000 });
  const page = await app.firstWindow({ timeout: 30_000 });
  const input = page.getByRole("textbox", { name: "消息", exact: true });
  await input.waitFor({ timeout: 20_000 });
  console.log(`Orbit 窗口和工作台首次就绪用时 ${((performance.now() - started) / 1_000).toFixed(1)} 秒`);
  const origin = new URL(page.url()).origin;
  assert.equal(new URL(page.url()).pathname, "/studio");
  assert.equal((await fetch(`${origin}/api/healthz`)).status, 403);
  assert.ok((await readFile(join(profile, "services.log.1"))).equals(legacyLog), "旧日志应完整归档");
  const profileUsed = await app.evaluate(({ app: desktop }) => desktop.getPath("userData"));
  assert.equal(profileUsed, profile);
  await verifyDesktopDiagnostics(app, page, profile);
  await page.getByRole("button", { name: "评测", exact: true }).click();
  await page.getByText("还没有评测。发布 Agent 版本后，即可导入数据集开始验收。", { exact: true }).waitFor();
  await page.getByRole("button", { name: "新建评测", exact: true }).click();
  const evaluationForm = page.getByRole("form", { name: "新建评测" });
  assert.equal(await evaluationForm.getByLabel("评测模式", { exact: true }).innerText(), "单版验收");
  await evaluationForm.getByLabel("验收版本", { exact: true }).waitFor();
  await evaluationForm.getByRole("button", { name: "质量门禁", exact: true }).click();
  const passRate = evaluationForm.getByLabel("候选最低通过率（%）", { exact: true });
  assert.equal(await passRate.inputValue(), "100");
  await passRate.fill("80");
  assert.equal(await passRate.inputValue(), "80");
  await page.getByRole("button", { name: "主页", exact: true }).click();
  await input.waitFor();
  const clipboardRead = await page.evaluate(async () => (await navigator.permissions.query({ name: "clipboard-read" })).state);
  assert.equal(clipboardRead, "denied");
  const processes = execFileSync("ps", ["-axo", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n")
    .map(row => row.trim().split(/\s+/).map(Number));
  const appTree = new Set([app.process().pid]);
  for (const parent of appTree) {
    for (const [pid, ppid] of processes) if (ppid === parent) appTree.add(pid);
  }
  const rssKiB = processes.reduce((total, [pid, , rss]) => total + (appTree.has(pid) ? rss : 0), 0);
  console.log(`工作台就绪时各进程 RSS 合计约 ${Math.round(rssKiB / 1024)} MiB（包含共享页）`);
  const serviceResponses = await page.evaluate(async () => Promise.all(
    ["/api/readyz", "/api/agents", "/api/workflows", "/api/skills"].map(async path => {
      const response = await fetch(path);
      return [response.status, await response.json()];
    }),
  ));
  assert.deepEqual(serviceResponses.map(([status, body]) => [status, body.ok]), Array(4).fill([200, true]));
  assert.ok(serviceResponses[3][1].skills.some(skill => skill.id === "remote-prd-review"));
  const registryUrl = await page.evaluate(async () => (await (await fetch("/api/skills/registry")).json()).registry.url);
  assert.equal((await fetch(registryUrl)).status, 401);
  await verifyLegacySession(page);
  await input.fill(prompt);
  const accepted = page.waitForResponse(response => response.request().method() === "POST" && /\/api\/workbench\/sessions\/[^/]+\/messages$/.test(new URL(response.url()).pathname));
  await page.getByRole("button", { name: "发送", exact: true }).click();
  assert.equal((await accepted).status(), 202);
  await page.getByText(reply, { exact: true }).waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: "停止生成", exact: true }).waitFor({ state: "hidden" });
  assert.equal(calls, 2);

  await page.getByRole("button", { name: "Workflow", exact: true }).click();
  const created = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/workflows");
  await page.getByRole("button", { name: "新建 Workflow", exact: true }).click();
  const initialDraft = (await (await created).json()).data;
  const name = "Orbit 桌面画布验收";
  await page.getByRole("textbox", { name: "流程名称" }).fill(name);
  const node = page.locator(".react-flow__node");
  await node.waitFor();
  const area = await node.boundingBox();
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width / 2 + 90, area.y + area.height / 2 + 55, { steps: 8 });
  await page.mouse.up();
  // 验证应用原生最小窗口中的保存反馈和版本入口。
  const size = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const previousSize = window.getSize();
    window.setSize(...window.getMinimumSize());
    return { previousSize, narrowWidth: window.getContentSize()[0] };
  });
  await page.waitForFunction(width => window.innerWidth === width, size.narrowWidth);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.locator(".workflow-document-save").getByText("已保存", { exact: true }).waitFor({ timeout: 5_000 });
  const draft = await page.evaluate(async id => (await (await fetch(`/api/workflows/${id}/export`)).json()).data, initialDraft.id);
  assert.notDeepEqual(draft.nodes[0].position, initialDraft.nodes[0].position);
  assert.equal(draft.name, name);
  await page.getByRole("button", { name: "发布", exact: true }).click();
  const lifecycle = page.getByRole("dialog", { name: "发布与版本" });
  await lifecycle.getByRole("button", { name: "发布新版本", exact: true }).waitFor();
  await lifecycle.getByRole("button", { name: "关闭", exact: true }).click({ timeout: 5_000 });
  await page.locator(".workflow-lifecycle-panel").waitFor({ state: "detached" });
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), size.previousSize);
  await page.getByRole("button", { name: "更多流程操作", exact: true }).click();
  await page.getByRole("button", { name: "查看 / 导出 JSON", exact: true }).click();
  const exportPath = join(profile, "exported-workflow.json");
  await app.evaluate(({ BrowserWindow, app: desktop }, path) => {
    const partition = BrowserWindow.getAllWindows()[0].webContents.session;
    desktop.orbitSmokeDownload = new Promise(resolve => partition.once("will-download", (_event, item) => {
      item.setSavePath(path);
      item.once("done", (_event, state) => resolve(state));
    }));
  }, exportPath);
  await page.getByRole("button", { name: "下载文件", exact: true }).click();
  const downloadState = await app.evaluate(({ app: desktop }) => Promise.race([
    desktop.orbitSmokeDownload, new Promise(resolve => setTimeout(() => resolve("timeout"), 8_000).unref()),
  ]));
  assert.equal(downloadState, "completed");
  const exportedDraft = JSON.parse(await readFile(exportPath, "utf8"));
  assert.equal(exportedDraft.name, name);
  await page.getByRole("button", { name: "✕", exact: true }).click();
  await page.getByRole("button", { name: "更多流程操作", exact: true }).click();
  await page.getByRole("button", { name: "查看 / 导出 JSON", exact: true }).click();
  await page.getByRole("button", { name: "关闭配置面板", exact: true }).click();
  await page.getByRole("button", { name: "更多流程操作", exact: true }).click();
  const rejectedChooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "导入 JSON", exact: true }).click();
  await (await rejectedChooser).setFiles({ name: "oversized-workflow.json", mimeType: "application/json", buffer: Buffer.alloc(2 * 1024 * 1024 + 1, 32) });
  await page.getByText("工作流 JSON 文件不能超过 2 MiB。", { exact: true }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: "流程名称" }).inputValue(), name);
  await page.getByRole("button", { name: "✕", exact: true }).click();
  await page.getByRole("button", { name: "更多流程操作", exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "导入 JSON", exact: true }).click();
  // 模拟用户在操作菜单收起后才完成原生文件选择。
  await page.getByRole("button", { name: "导入 JSON", exact: true }).waitFor({ state: "hidden" });
  await (await chooser).setFiles({
    name: "desktop-smoke.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...exportedDraft, name: "已导入的桌面流程" })),
  });
  await page.getByRole("button", { name: "导入到画布", exact: true }).click();
  const importedName = "已导入的桌面流程";
  await page.waitForFunction(name => document.querySelector('input[aria-label="流程名称"]')?.value === name, importedName);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.locator(".workflow-document-save").getByText("已保存", { exact: true }).waitFor();

  const searchWorkflow = { ...draft, id: "desktop-search-workflow", name: "桌面搜索验收 Workflow", revision: 0 };
  const createdSearchWorkflow = await page.evaluate(async workflow => (await fetch("/api/workflows", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draft: workflow }),
  })).status, searchWorkflow);
  assert.equal(createdSearchWorkflow, 201);
  await verifyWorkbenchSearch(page, { workbenchTitle: prompt, sessionId: legacySession.id,
    sessionTitle: legacySession.history[0].content, workflowId: searchWorkflow.id, workflowTitle: searchWorkflow.name });

  const savedBounds = await app.evaluate(({ BrowserWindow, screen }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const { x, y, width, height } = screen.getDisplayMatching(window.getBounds()).workArea;
    const [minWidth, minHeight] = window.getMinimumSize();
    const windowWidth = Math.max(minWidth, Math.min(width - 40, 900));
    const windowHeight = Math.max(minHeight, Math.min(height - 40, 660));
    window.setBounds({ x: x + Math.max(0, Math.min(20, width - windowWidth)), y: y + Math.max(0, Math.min(20, height - windowHeight)),
      width: windowWidth, height: windowHeight });
    return window.getNormalBounds();
  });
  await app.close();
  app = undefined;
  await assert.rejects(fetch(`${origin}/api/healthz`));
  app = await electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], env, timeout: 30_000 });
  const reopened = await app.firstWindow({ timeout: 30_000 });
  await reopened.waitForURL(`${origin}/studio`);
  const history = reopened.getByRole("region", { name: "会话消息" });
  await reopened.getByRole("textbox", { name: "消息", exact: true }).waitFor({ timeout: 20_000 });
  await verifyLegacySession(reopened);
  assert.deepEqual(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNormalBounds()), savedBounds);
  if (!await history.getByText(reply, { exact: true }).count()) {
    await reopened.getByRole("list", { name: "最近对话" }).getByText(prompt, { exact: true }).click();
  }
  await history.getByText(prompt, { exact: true }).waitFor();
  await history.getByText(reply, { exact: true }).waitFor();
  await reopened.getByRole("button", { name: "Workflow", exact: true }).click();
  await reopened.getByRole("button", { name: importedName, exact: true }).click();
  const reopenedCanvas = reopened.locator(".react-flow");
  // 传入另一个画布的子图，验证粘贴事件而不改动用户的系统剪贴板。
  await reopenedCanvas.evaluate((canvas, workflow) => {
    const [node] = workflow.nodes;
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", JSON.stringify({ kind: "orbit-workflow-selection-v1", sourceWorkflowId: workflow.id,
      nodes: [{ id: node.id, position: node.position, type: "workflow", data: { node } }], edges: [] }));
    canvas.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, { ...draft, id: "clipboard-source" });
  await reopened.waitForFunction(() => document.querySelectorAll(".react-flow__node").length === 2);
  assert.equal(calls, 2);
  const continued = await reopened.evaluate(async ({ id, message }) => {
    const sent = await fetch(`/api/sessions/${id}/messages`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }),
    }).then(response => response.json());
    const detail = await fetch(`/api/sessions/${id}/transcript`).then(response => response.json());
    return { sent, detail };
  }, { id: legacySession.id, message: legacyPrompt });
  assert.equal(continued.sent.ok, true, JSON.stringify(continued.sent));
  assert.deepEqual(continued.detail.session.messages, [...legacySession.history,
    { role: "user", content: legacyPrompt }, { role: "assistant", content: legacyReply }]);
  assert.equal(calls, 3);
  // 即使最后一个窗口已关闭，明确退出仍要关闭本机监听。
  const lastWindowClosed = reopened.waitForEvent("close");
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
  await lastWindowClosed;
  const appExited = app.waitForEvent("close");
  await app.evaluate(({ app: desktop }) => { setImmediate(() => desktop.quit()); });
  await appExited;
  app = undefined;
  await assert.rejects(fetch(`${origin}/api/healthz`));
  console.log("Orbit 桌面 smoke 通过。覆盖本机服务、系统诊断、工作台工具、流式回复、最小窗口保存与版本入口、文件导入导出、窗口位置与大小恢复、应用退出及历史恢复。");
} catch (error) {
  const log = await readFile(join(profile, "services.log"), "utf8").catch(() => "");
  if (log) console.error(log.slice(-32_768));
  throw error;
} finally {
  await app?.close();
  provider.closeAllConnections();
  provider.close();
  await rm(profile, { recursive: true, force: true });
}
