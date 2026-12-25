import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createTestDraft } from "../../bff/test/unit/workflows/test-fixtures.ts";

/** 通过打包窗口的同源请求检验实际 BFF、Runtime 和技能目录。 */
export async function verifyProductActions(page, modelId, csvEnabled) {
  async function request(path, body) {
    const result = await page.evaluate(async ({ path, body }) => {
      const response = await fetch(path, body === undefined ? undefined : {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      return { status: response.status, payload: await response.json() };
    }, { path, body });
    assert.equal(result.payload.ok, true, `${path} (${result.status}): ${JSON.stringify(result.payload)}`);
    return result.payload;
  }
  async function completed(runId) {
    for (let remaining = 100; remaining > 0; remaining--) {
      const { data } = await request(`/api/workflow-runs/${runId}`);
      if (data.status === "succeeded") return data;
      assert.ok(["queued", "running"].includes(data.status), JSON.stringify(data));
      await delay(80);
    }
    assert.fail(`运行 ${runId} 未在期限内结束`);
  }

  const { agent } = await request("/api/agents", {
    name: "桌面验收 Agent", systemPrompt: "总结输入任务", configuration: { modelId },
  });
  const { version } = await request(`/api/agents/${agent.id}/versions`, {});
  assert.equal(version.modelId, modelId);
  const trial = (await request(`/api/agents/${agent.id}/tests`, { versionId: version.id, inputs: { task: "测试" } })).data;
  assert.equal(trial.configuration.versionId, version.id);
  await completed(trial.run.id);

  const draft = createTestDraft("desktop-maturity-production");
  await request("/api/workflows", { draft });
  const published = (await request(`/api/workflows/${draft.id}/publish`, { expectedRevision: 0 })).data;
  const run = (await request("/api/workflow-runs", { workflowId: draft.id, versionId: published.id, mode: "production" })).data;
  assert.equal((await completed(run.id)).versionId, published.id);

  const { registry } = await request("/api/skills/registry/sync", {});
  assert.ok(registry.skillCount > 0);
  await request("/api/skills/remote-prd-review/download", {});
  const { skill } = await request("/api/skills/remote-prd-review/install", { version: "1.0.0" });
  assert.equal(skill.installedVersion, "1.0.0");

  const { data: space } = await request("/api/local-agent-spaces", { name: "桌面 CSV 验收" });
  const path = `/api/agent-spaces/${space.id}`;
  await page.reload();
  await page.getByRole("button", { name: `在 ${space.name} 新聊天`, exact: true }).click();
  const upload = page.getByLabel("上传文件", { exact: true });
  await upload.waitFor({ state: "attached" });
  await page.evaluate(() => {
    const live = new Set();
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      const url = create(blob);
      if (blob instanceof File && blob.name.startsWith("desktop-memory-")) live.add(url);
      return url;
    };
    URL.revokeObjectURL = url => { live.delete(url); revoke(url); };
    globalThis.orbitSmokeLiveUploadUrls = live;
  });
  for (let index = 0; index < 3; index++) {
    const name = `desktop-memory-${index}.csv`;
    const uploaded = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === `${path}/files`);
    await upload.setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from("region,sales\nEast,10\n") });
    assert.equal((await uploaded).status(), 200);
    await page.getByRole("link", { name: `下载 ${name}`, exact: true }).waitFor();
  }
  assert.equal(await page.evaluate(() => globalThis.orbitSmokeLiveUploadUrls.size), 0, "上传后应释放临时文件 URL");
  await page.getByRole("list", { name: "最近对话" }).getByText("模型连接失败检查", { exact: true }).click();
  await upload.waitFor({ state: "detached" });

  if (csvEnabled) {
    await request(`${path}/agents`, { versionId: version.id });
    const { data: input } = await request(`${path}/files`, { name: "desktop.csv", csv: "region,sales\nEast,10\nEast,20\n" });
    const { data: session } = await request("/api/workbench/sessions", { modelId, workspaceId: space.id });
    await request(`/api/workbench/sessions/${session.id}/messages`, {
      revision: session.revision, turnId: crypto.randomUUID(), message: "桌面 CSV 汇总", spaceRun: { versionId: version.id, inputIds: [input.id] },
    });
    let outputId;
    for (let remaining = 100; remaining > 0; remaining--) {
      const { data } = await request(`/api/workbench/sessions/${session.id}`);
      const turn = data.turns.at(-1);
      if (turn?.status === "succeeded") {
        const { data: detail } = await request(path);
        outputId = detail.runs.find(run => run.sessionId === session.id)?.outputId;
        break;
      }
      assert.ok(!turn || ["queued", "running"].includes(turn.status), JSON.stringify(turn));
      await delay(100);
    }
    assert.ok(outputId, "空间运行应保存报表");
    const report = await page.evaluate(async url => {
      const response = await fetch(url);
      return { status: response.status, csv: await response.text() };
    }, `${path}/files/${outputId}`);
    assert.equal(report.status, 200);
    assert.match(report.csv, /East,30/);
  }
  console.log(`产品动作通过。覆盖 Agent 发布与试跑、Workflow 发布运行、技能同步下载与安装${csvEnabled ? "、Docker CSV 报表" : ""}。`);
}
