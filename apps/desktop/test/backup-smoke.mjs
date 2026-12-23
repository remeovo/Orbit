import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron } from "playwright";

/** 在打包应用验证备份、原地恢复和隔离迁移。 */
export async function verifyDesktopBackup({ app, page, profile, executablePath, env, modelReference }) {
  const backupParent = join(profile, "backups");
  const restoredProfile = join(profile, "restored-profile");
  await mkdir(backupParent);
  const stubFolderPicker = directory => app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: !path, filePaths: path ? [path] : [] });
  }, directory);
  const request = (target, path, body) => target.evaluate(async ({ path, body }) => {
    const response = await fetch(path, body === undefined ? undefined : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }, { path, body });
  const skill = { files: [
    { path: "SKILL.md", content: "---\nname: backup-fixture-skill\ndescription: Backup fixture\n---\nPortable instructions.\n" },
    { path: "skill.json", content: JSON.stringify({ id: "backup-fixture-skill", name: "Backup fixture", version: "1.0.0" }) },
  ] };
  assert.equal((await request(page, "/api/skills/upload", skill)).status, 201);
  assert.equal((await request(page, "/api/skills/backup-fixture-skill/download", {})).status, 200);
  const originalConnections = (await request(page, "/api/model-connections")).data;
  assert.equal(originalConnections.connections.find(item => item.reference === modelReference)?.hasApiKey, true);
  await page.goto(`${new URL(page.url()).origin}/studio#settings/system`);
  const panel = page.getByRole("region", { name: "工作区备份", exact: true });
  const create = panel.getByRole("button", { name: "创建备份", exact: true });
  await stubFolderPicker(null);
  await create.click();
  await create.waitFor();
  assert.deepEqual(await readdir(backupParent), []);
  // 同一窗口在服务重启后显示创建回执，随后重新读取原工作区。
  await stubFolderPicker(backupParent);
  await create.click();
  await panel.getByText(/备份校验通过/).waitFor({ timeout: 60_000 });
  const names = await readdir(backupParent);
  assert.equal(names.length, 1);
  const backup = join(backupParent, names[0]);
  const manifest = JSON.parse(await readFile(join(backup, "orbit-backup.json"), "utf8"));
  assert.ok(manifest.files.some(file => file.path === ".data/workflows/workflows.sqlite"));
  assert.ok(manifest.files.some(file => file.path.startsWith(".data/registry/packages/backup-fixture-skill/")));
  await assert.rejects(access(join(backup, "workspace/.runtime/model-connections/key")), { code: "ENOENT" });
  const catalog = await readFile(join(backup, "workspace/.runtime/model-connections/connections.json"), "utf8");
  assert.doesNotMatch(catalog, /desktop-fixture-key|encryptedKey/);
  assert.equal((await request(page, "/api/model-connections")).data.connections.find(item => item.reference === modelReference)?.hasApiKey, true);
  const verify = panel.getByRole("button", { name: "校验备份", exact: true });
  await stubFolderPicker(backupParent);
  await verify.click();
  await panel.getByRole("alert").getByText(/备份校验失败/).waitFor();
  await stubFolderPicker(backup);
  await verify.click();
  await panel.getByText(/备份校验通过/).waitFor();
  const liveAgent = "备份创建后新增的 Agent";
  assert.equal((await request(page, "/api/agents", { name: liveAgent, systemPrompt: "保留原工作区", configuration: { modelId: modelReference } })).status, 201);
  const restore = panel.getByRole("button", { name: "恢复工作区", exact: true });
  const messageLog = join(profile, "restore-dialogs.jsonl");
  const stubConfirmation = approve => app.evaluate(({ dialog }, { path, approve }) => {
    dialog.showMessageBox = async (_window, options) => {
      const { appendFileSync } = process.getBuiltinModule("node:fs");
      const { message, detail, defaultId } = options;
      appendFileSync(path, `${JSON.stringify({ message, detail, defaultId })}\n`);
      return { response: options.type === "warning" && approve ? 1 : 0 };
    };
  }, { path: messageLog, approve });
  const messages = async () => (await readFile(messageLog, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  await stubConfirmation(false);
  await restore.click();
  await panel.getByRole("status").waitFor({ state: "hidden" });
  assert.match((await messages())[0].message, /替换当前工作区/);
  assert.equal((await messages())[0].defaultId, 0);
  assert.ok((await request(page, "/api/agents")).data.agents.some(agent => agent.name === liveAgent));

  // 格式及摘要有效，但 Registry 数据与服务不兼容，触发真实启动失败。
  const incompatible = join(backupParent, "incompatible");
  await cp(backup, incompatible, { recursive: true });
  const registryRecord = manifest.files.find(file => file.path === ".data/registry/registry.sqlite");
  const registryPath = join(incompatible, "workspace", registryRecord.path);
  const registry = new DatabaseSync(registryPath);
  try { registry.exec("ALTER TABLE skill_versions RENAME COLUMN manifest_json TO unavailable"); }
  finally { registry.close(); }
  const registryBody = await readFile(registryPath);
  const incompatibleFiles = manifest.files.map(file => file === registryRecord
    ? { ...file, bytes: registryBody.length, sha256: createHash("sha256").update(registryBody).digest("hex") } : file);
  await writeFile(join(incompatible, "orbit-backup.json"), JSON.stringify({ ...manifest, files: incompatibleFiles }));
  await stubFolderPicker(incompatible);
  await stubConfirmation(true);
  await restore.click();
  await panel.getByRole("alert").getByText(/已切回原工作区/).waitFor({ timeout: 60_000 });
  assert.ok((await request(page, "/api/agents")).data.agents.some(agent => agent.name === liveAgent));
  assert.equal((await request(page, "/api/model-connections")).data.connections.find(item => item.reference === modelReference)?.hasApiKey, true);

  const settingsUrl = page.url();
  await stubFolderPicker(backup);
  const reloaded = page.waitForEvent("load", { timeout: 60_000 });
  await restore.click();
  await reloaded;
  assert.equal(page.url(), settingsUrl);
  await restore.waitFor();
  const retained = (await readdir(profile)).filter(name => name.startsWith("workspace-before-restore-"));
  assert.equal(retained.length, 1);
  const previous = join(profile, retained[0]);
  const receipt = (await messages()).find(item => item.message === "工作区已恢复");
  assert.ok(receipt?.detail.includes(previous));
  await access(join(previous, ".runtime/model-connections/key"));
  assert.equal((await request(page, "/api/agents")).data.agents.some(agent => agent.name === liveAgent), false);
  await page.getByRole("button", { name: "主页", exact: true }).click();
  await verifyRestoredData(page);
  await app.close();

  await mkdir(restoredProfile);
  await cp(join(backup, "workspace"), join(restoredProfile, "workspace"), { recursive: true });
  const restored = await electron.launch({ executablePath, args: [`--user-data-dir=${restoredProfile}`], env, timeout: 30_000 });
  try {
    const window = await restored.firstWindow();
    await window.getByRole("textbox", { name: "消息", exact: true }).waitFor({ timeout: 25_000 });
    await verifyRestoredData(window);
  } finally { await restored.close(); }
  console.log("桌面备份验收通过，覆盖取消、启动失败回退、应用内恢复、原工作区保留与隔离迁移。");

  async function verifyRestoredData(window) {
    await window.getByRole("list", { name: "最近对话" }).getByText("模型连接失败检查", { exact: true }).click();
    await window.getByText("本机模型验收完成", { exact: true }).waitFor();
    assert.ok((await request(window, "/api/agents")).data.agents.some(agent => agent.name === "桌面验收 Agent"));
    assert.equal((await request(window, "/api/workflows/desktop-maturity-production/versions")).data.data.length, 1);
    assert.equal((await request(window, "/api/skills")).data.skills.find(skill => skill.id === "remote-prd-review")?.installedVersion, "1.0.0");
    assert.equal((await request(window, "/api/skills/backup-fixture-skill/download", {})).status, 200);
    assert.equal((await request(window, "/api/model-connections")).data.connections.find(item => item.reference === modelReference)?.hasApiKey, false);
  }
}
