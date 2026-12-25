import assert from "node:assert/strict";
import { builtinNodeRegistry } from "../../../packages/workflow-core/dist/index.js";
import { createTestDraft } from "../../bff/test/unit/workflows/test-fixtures.ts";

const successTitle = "运行中心 · 后台生成";
const failureTitle = "运行中心 · 条件失败";
const approvalTitle = "运行中心 · 人工审批";
export const runCenterModelPrompt = "运行中心后台验收请求";

function insertNode(draft, type, config, output) {
  const definition = builtinNodeRegistry.get(type);
  draft.nodes.splice(1, 0, {
    kind: "builtin", id: "check", type, label: definition.label, version: definition.version,
    position: { x: 0, y: 80 }, config, ports: definition.createPorts(config),
  });
  draft.edges = [
    { id: "start-check", source: { nodeId: "start", portId: "out" }, target: { nodeId: "check", portId: "in" } },
    { id: "check-end", source: { nodeId: "check", portId: output }, target: { nodeId: "end", portId: "in" } },
  ];
}

/** 启动真实运行，并让一条模型调用跨越窗口关闭。 */
export async function launchRunCenterFixtures(page, model) {
  const success = { ...createTestDraft("desktop-center-success"), name: successTitle };
  insertNode(success, "llm", { ...builtinNodeRegistry.get("llm").createDefaultConfig(), model,
    prompt: { kind: "literal", value: runCenterModelPrompt } }, "text");
  const failure = { ...createTestDraft("desktop-center-failure"), name: failureTitle };
  failure.nodes[0].config.inputs = [{ id: "sample", name: "示例", dataType: "string", required: true }];
  failure.nodes[0].ports = builtinNodeRegistry.get("start").createPorts(failure.nodes[0].config);
  insertNode(failure, "condition", { mode: "cases", expression: "", inputBindings: {},
    cases: [{ id: "match", label: "命中", expression: "false" }] }, "match");
  const approval = { ...createTestDraft("desktop-center-approval"), name: approvalTitle };
  insertNode(approval, "human-approval", builtinNodeRegistry.get("human-approval").createDefaultConfig(), "approved");
  return page.evaluate(async drafts => {
    async function post(path, body) {
      const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) throw new Error(`${path} ${response.status}: ${JSON.stringify(result)}`);
      return result.data;
    }
    const launches = await Promise.all(drafts.map(async draft => {
      await post("/api/workflows", { draft });
      const version = await post(`/api/workflows/${draft.id}/publish`, { expectedRevision: 0 });
      return post("/api/workflow-runs", { workflowId: draft.id, mode: "production", versionId: version.id,
        inputs: draft.id === "desktop-center-failure" ? { sample: "保留的原始输入" } : {} });
    }));
    return launches[1];
  }, [success, failure, approval]);
}

/** 界面验证跨运行结果、人工恢复、按原版本和输入重跑，以及保留画布。 */
export async function verifyWorkflowRunCenter(page, failed) {
  await page.getByRole("button", { name: "Workflow", exact: true }).click();
  await page.getByRole("tab", { name: "运行中心", exact: true }).click();
  const table = page.getByRole("table", { name: "Workflow 运行记录" });
  const row = title => table.getByRole("row").filter({ hasText: title });
  await row(successTitle).getByText("成功", { exact: true }).waitFor({ timeout: 20_000 });
  await row(failureTitle).getByText("失败", { exact: true }).waitFor();
  await row(approvalTitle).getByText("等待处理", { exact: true }).waitFor();
  assert.match(await table.getByRole("row").nth(1).innerText(), /人工审批/);
  const detail = page.getByRole("dialog", { name: "Workflow 运行详情" });
  await row(approvalTitle).getByRole("button").click();
  await detail.getByRole("button", { name: "同意并继续", exact: true }).click();
  await detail.locator(".orbit-run-center-status").filter({ hasText: "成功" }).waitFor();
  await detail.getByRole("button", { name: "关闭详情", exact: true }).click();
  await detail.waitFor({ state: "hidden" });

  const statusFilter = page.getByRole("button", { name: "按运行状态筛选" });
  await statusFilter.click();
  await page.getByRole("option", { name: "失败", exact: true }).click();
  await row(successTitle).waitFor({ state: "detached" });
  await row(failureTitle).getByRole("button").click();
  await detail.getByRole("button", { name: "使用原输入重跑", exact: true }).click();
  await detail.getByRole("region", { name: "确认重跑" }).getByText(/保留的原始输入/).waitFor();
  const retried = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === `/api/workflow-runs/${failed.id}/retry`);
  await detail.getByRole("button", { name: "确认重跑", exact: true }).click();
  const retriedResponse = await retried;
  assert.equal(retriedResponse.status(), 201, await retriedResponse.text());
  const { data: next } = await retriedResponse.json();
  assert.notEqual(next.id, failed.id);
  assert.equal(next.versionId, failed.versionId);
  assert.deepEqual(next.inputs, failed.inputs);
  await detail.getByText(next.id, { exact: true }).waitFor();
  await detail.getByRole("button", { name: "关闭详情", exact: true }).click();
  await detail.waitFor({ state: "hidden" });

  await page.getByRole("tab", { name: "工作流", exact: true }).click();
  await page.getByRole("button", { name: successTitle, exact: true }).click();
  const title = page.getByRole("textbox", { name: "流程名称" });
  const rejectSave = route => route.fulfill({ status: 503, json: { ok: false } });
  const autosave = "**/api/workflows/*/autosave";
  await page.route(autosave, rejectSave);
  try {
    await title.fill("尚未保存的画布标题");
    await page.getByRole("tab", { name: "运行中心", exact: true }).click();
    await title.waitFor({ state: "hidden" });
    assert.equal(await statusFilter.innerText(), "失败");
    await page.getByRole("tab", { name: "工作流", exact: true }).click();
    assert.equal(await title.inputValue(), "尚未保存的画布标题");
  } finally {
    await page.unroute(autosave, rejectSave);
  }
  console.log("运行中心验收通过。覆盖关闭窗口后收敛、状态筛选、人工审批、按原版本和输入重跑、保留未保存画布。");
}
