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
    await dialog.getByRole("option", { name: new RegExp(sessionTitle) }).waitFor();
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
  await dialog.getByRole("option", { name: new RegExp(sessionTitle) }).waitFor();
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
  console.log("快速查找验收通过。覆盖四类资源跳转、中文组字、快捷键、过期搜索取消、焦点恢复、失效结果和按需读取详情。");
}
