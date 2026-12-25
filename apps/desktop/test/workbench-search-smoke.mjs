import assert from "node:assert/strict";

/** 从打包版工作台操作真实搜索、运行时查询和资源导航。 */
export async function verifyWorkbenchSearch(page, { workbenchTitle, sessionId, sessionTitle, workflowId, workflowTitle }) {
  const entry = page.getByRole("button", { name: "快速查找", exact: true });
  const dialog = page.getByRole("dialog", { name: "快速查找", exact: true });
  const field = dialog.getByRole("combobox", { name: "搜索工作台" });
  const history = page.getByRole("region", { name: "会话消息" });
  const agentTitle = "桌面搜索验收 Agent";
  const agent = await page.evaluate(async name => {
    const response = await fetch("/api/agents", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, systemPrompt: "验收标题级搜索" }) });
    return (await response.json()).agent;
  }, agentTitle);
  assert.ok(agent?.id);

  await entry.click();
  assert.equal(await field.evaluate(input => input === document.activeElement), true);
  await field.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(await entry.evaluate(button => button === document.activeElement), true);

  const requests = [];
  const record = request => requests.push(new URL(request.url()).pathname);
  page.on("request", record);
  try {
    await page.keyboard.press("Meta+Shift+K");
    await dialog.waitFor();
    await field.dispatchEvent("compositionstart", { data: "" });
    await field.fill(sessionTitle);
    await page.waitForTimeout(240);
    assert.ok(!requests.includes("/api/search/query"), "输入法组字时不发送搜索");
    await field.dispatchEvent("compositionend", { data: sessionTitle });
    await dialog.getByRole("option", { name: new RegExp(sessionTitle) }).first().waitFor();
    const detailPath = `/api/sessions/${sessionId}`;
    assert.ok(!requests.some(path => path === detailPath || path === `${detailPath}/transcript`), JSON.stringify(requests));
    await field.press("Enter");
    await dialog.waitFor({ state: "detached" });
    await history.getByText(sessionTitle, { exact: true }).waitFor();
  } finally {
    page.off("request", record);
  }

  await entry.click();
  const delayed = await page.evaluateHandle(() => {
    const originalFetch = window.fetch;
    let signal, respond;
    window.fetch = (url, options) => {
      if (url !== "/api/search/query" || JSON.parse(options?.body ?? "{}").query !== "过期查询") return originalFetch(url, options);
      signal = options.signal;
      return new Promise(resolve => { respond = resolve; });
    };
    return {
      get started() { return Boolean(respond); },
      get cancelled() { return signal?.aborted; },
      finish() {
        respond(new Response(JSON.stringify({ ok: true, unavailable: [], hasMore: false,
          items: [{ kind: "workflow", id: "late", title: "不应显示的旧结果", updatedAt: 1 }] })));
        window.fetch = originalFetch;
      },
    };
  });
  await field.fill("过期查询");
  await page.waitForFunction(state => state.started, delayed);
  await field.fill(sessionTitle);
  await dialog.getByRole("option", { name: new RegExp(sessionTitle) }).first().waitFor();
  assert.equal(await delayed.evaluate(state => state.cancelled), true);
  await delayed.evaluate(state => state.finish());
  await delayed.dispose();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await dialog.getByText("不应显示的旧结果").count(), 0);
  await field.press("Escape");
  await dialog.waitFor({ state: "detached" });

  async function query(title, category) {
    await entry.click();
    await dialog.getByRole("button", { name: category, exact: true }).click();
    await field.fill(title);
    return dialog.getByRole("option", { name: new RegExp(title) });
  }

  const spaceName = "桌面搜索验收工作区";
  await page.getByRole("button", { name: "新建工作区" }).click();
  await page.getByRole("textbox", { name: "工作区名称" }).fill(spaceName);
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await page.getByRole("button", { name: spaceName, exact: true }).waitFor();
  const current = page.getByRole("list", { name: "最近对话" }).locator('[aria-current="page"]');
  await current.locator("..").getByRole("button", { name: `对话操作 ${sessionTitle}` }).click();
  await page.getByRole("menuitem", { name: "移动位置" }).hover();
  await page.getByRole("menuitem", { name: spaceName }).click();
  await page.getByRole("list", { name: `${spaceName}的对话` }).getByRole("button", { name: sessionTitle, exact: true }).waitFor();
  const sameTitle = await query(sessionTitle, "Agent 对话");
  await sameTitle.filter({ hasText: spaceName }).waitFor();
  const boundAgent = sameTitle.filter({ hasText: "桌面验收助手" });
  await boundAgent.waitFor();
  assert.equal(await sameTitle.count(), 2);
  await boundAgent.click();
  await history.getByText("同名会话的验收回复", { exact: true }).waitFor();

  await (await query(agentTitle, "Agent")).click();
  const agentDrawer = page.getByRole("dialog", { name: "Agent 详情" });
  await agentDrawer.getByRole("heading", { name: agentTitle }).waitFor();
  await agentDrawer.getByRole("button", { name: "关闭详情", exact: true }).click();
  const obsolete = await query(agentTitle, "Agent");
  await obsolete.waitFor();
  assert.equal(await page.evaluate(async id => (await fetch(`/api/agents/${id}`, { method: "DELETE" })).ok, agent.id), true);
  await obsolete.click();
  await dialog.getByText("这条结果已失效，已重新查找。", { exact: true }).waitFor();
  assert.equal(await field.inputValue(), agentTitle);
  await field.press("Escape");

  await page.getByRole("button", { name: "Workflow", exact: true }).click();
  const canvasTitle = page.getByRole("textbox", { name: "流程名称" });
  const originalTitle = await canvasTitle.inputValue();
  const unsavedTitle = `${originalTitle}（未保存）`;
  const autosave = "**/api/workflows/*/autosave";
  const releaseAutoSave = Promise.withResolvers();
  let arrived = false;
  const controlAutosave = async route => {
    if (arrived) return route.fulfill({ status: 503, json: { message: "测试暂停自动保存" } });
    arrived = true;
    await releaseAutoSave.promise;
    await route.continue();
  };
  await page.route(autosave, controlAutosave);
  try {
    const started = page.waitForRequest(autosave, { timeout: 5_000 });
    await canvasTitle.fill(`${originalTitle}（自动保存中）`);
    const request = await started;
    const completed = page.waitForResponse(response => response.request() === request && response.ok());
    await canvasTitle.fill(unsavedTitle);
    releaseAutoSave.resolve();
    await completed;
    await page.locator(".workflow-document-save").getByText(/待保存|保存失败/).waitFor({ timeout: 5_000 });
    const blockedWorkflow = await query(workflowTitle, "Workflow");
    await blockedWorkflow.waitFor();
    const selected = await field.getAttribute("aria-activedescendant");
    await field.press("Enter");
    await dialog.getByRole("status").filter({ hasText: "当前画布有未保存修改，请先保存后再打开另一工作流。" }).waitFor({ timeout: 5_000 });
    assert.equal(await field.inputValue(), workflowTitle);
    assert.equal(await field.getAttribute("aria-activedescendant"), selected);
    assert.equal(await blockedWorkflow.getAttribute("aria-selected"), "true");
    await field.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await canvasTitle.inputValue(), unsavedTitle);
    await canvasTitle.fill(originalTitle);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.locator(".workflow-document-save").getByText("已保存", { exact: true }).waitFor();
  } finally {
    releaseAutoSave.resolve();
    await page.unroute(autosave, controlAutosave);
  }

  requests.length = 0;
  page.on("request", record);
  try {
    const workflow = await query(workflowTitle, "Workflow");
    await workflow.waitFor();
    assert.ok(!requests.includes(`/api/workflows/${workflowId}`), "搜索 Workflow 时只读取名称");
    await workflow.click();
  } finally {
    page.off("request", record);
  }
  await page.waitForFunction(title => document.querySelector('input[aria-label="流程名称"]')?.value === title, workflowTitle);
  await (await query(workbenchTitle, "主助手对话")).click();
  await history.getByText(workbenchTitle, { exact: true }).waitFor();
  console.log("快速查找验收通过。覆盖四类资源跳转、同名会话区分、未保存画布保护、中文组字、快捷键、过期搜索取消、焦点恢复和失效结果。");
}
