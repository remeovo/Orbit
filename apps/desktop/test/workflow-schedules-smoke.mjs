import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createTestDraft } from "../../bff/test/unit/workflows/test-fixtures.ts";

const workflowId = "desktop-schedule-smoke";
const title = "定时运行验收";
const list = `/api/workflow-schedules?workflowId=${workflowId}`;

/** Create a plan through the release UI, scheduled for the next safely reachable UTC minute. */
export async function createWorkflowSchedule(page) {
  const version = await page.evaluate(async draft => {
    async function post(path, body) {
      const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(await response.text());
      return (await response.json()).data;
    }
    await post("/api/workflows", { draft });
    return post(`/api/workflows/${draft.id}/publish`, { expectedRevision: 0 });
  }, { ...createTestDraft(workflowId), name: title });
  await page.getByRole("button", { name: "Workflow", exact: true }).click();
  await page.getByRole("tab", { name: "工作流", exact: true }).click();
  await page.getByRole("button", { name: title, exact: true }).click();
  await page.getByRole("button", { name: "发布", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "发布与版本" });
  await drawer.getByText("定时运行", { exact: true }).click();
  const panel = drawer.getByRole("region", { name: "定时运行" });
  await panel.getByRole("button", { name: "新建定时计划" }).click();
  const frequency = panel.getByRole("button", { name: "频率", exact: true });
  await frequency.click();
  await page.getByRole("option", { name: "每周一", exact: true }).click();
  assert.match(await frequency.innerText(), /每周一/);
  await frequency.click();
  await page.getByRole("option", { name: "每天", exact: true }).click();
  const nextMinute = Math.ceil((Date.now() + 18_000) / 60_000) * 60_000;
  await panel.getByLabel("时区", { exact: true }).fill("UTC");
  await panel.locator("input[type=time]").fill(new Date(nextMinute).toISOString().slice(11,16));
  const created = page.waitForResponse(response => new URL(response.url()).pathname === "/api/workflow-schedules" && response.request().method() === "POST");
  await panel.getByRole("button", { name: "创建计划", exact: true }).click();
  const response = await created;
  assert.equal(response.status(), 201, await response.text());
  const { data: plan } = await response.json();
  assert.equal(plan.nextFireAt, nextMinute);
  assert.equal(plan.versionId, version.id);
  await panel.getByText(/启用中/).waitFor();
  if (process.env.ORBIT_WORKFLOW_SCHEDULE_SCREENSHOT) await page.screenshot({ path: process.env.ORBIT_WORKFLOW_SCHEDULE_SCREENSHOT });
  await drawer.getByRole("button", { name: "关闭", exact: true }).click();
  await drawer.waitFor({ state: "hidden" });
  return plan;
}

/** Wait for real Cron, then verify its linked run and persisted pause state. */
export async function verifyWorkflowSchedule(page, plan) {
  const deadline = Math.max(Date.now() + 15_000, plan.nextFireAt + 25_000);
  let current;
  do {
    [current] = await page.evaluate(async path => (await fetch(path).then(response => response.json())).data, list);
    if (current.history.some(item => item.status === "started")) break;
    await delay(500);
  } while (Date.now() < deadline);
  assert.equal(current.history.length, 1, JSON.stringify(current.history));
  assert.equal(current.history[0].status, "started", JSON.stringify(current.history));
  const [receipt] = current.history;
  assert.equal(receipt.scheduledAt, plan.nextFireAt);
  await page.getByRole("button", { name: "Workflow", exact: true }).click();
  await page.getByRole("tab", { name: "运行中心", exact: true }).click();
  const row = page.getByRole("table", { name: "Workflow 运行记录" }).getByRole("row").filter({ hasText: title });
  await row.getByText("成功", { exact: true }).waitFor();
  assert.match(await row.innerText(), /定时计划/);
  const run = await page.evaluate(async id => (await fetch(`/api/workflow-runs/${id}`).then(response => response.json())).data, receipt.runId);
  assert.equal(run.versionId, plan.versionId);
  await page.evaluate(async id => {
    const response = await fetch(`/api/workflow-schedules/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "paused" }) });
    if (!response.ok) throw new Error(await response.text());
  }, plan.id);
  console.log("定时运行验收通过。Mastra 到点触发固定发布版本，运行中心展示计划来源。");
  return receipt.runId;
}

export async function verifyScheduleAfterRestart(page, id, runId) {
  const [plan] = await page.evaluate(async path => (await fetch(path).then(response => response.json())).data, list);
  assert.equal(plan.id, id);
  assert.equal(plan.status, "paused");
  assert.deepEqual(plan.history.map(item => item.runId), [runId]);
}
