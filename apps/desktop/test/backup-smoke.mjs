import assert from "node:assert/strict";
import { access, cp, mkdir, readFile, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron } from "playwright";

/** 从打包应用创建并校验备份，关闭源应用后用隔离配置启动副本。 */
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
  await app.close();
  await rename(join(profile, "workspace"), join(profile, "source-workspace"));

  await mkdir(restoredProfile);
  await cp(join(backup, "workspace"), join(restoredProfile, "workspace"), { recursive: true });
  const restored = await electron.launch({ executablePath, args: [`--user-data-dir=${restoredProfile}`], env, timeout: 30_000 });
  try {
    const window = await restored.firstWindow();
    await window.getByRole("textbox", { name: "消息", exact: true }).waitFor({ timeout: 25_000 });
    await window.getByRole("list", { name: "最近对话" }).getByText("模型连接失败检查", { exact: true }).click();
    await window.getByText("本机模型验收完成", { exact: true }).waitFor();
    assert.ok((await request(window, "/api/agents")).data.agents.some(agent => agent.name === "桌面验收 Agent"));
    assert.equal((await request(window, "/api/workflows/desktop-maturity-production/versions")).data.data.length, 1);
    assert.equal((await request(window, "/api/skills")).data.skills.find(skill => skill.id === "remote-prd-review")?.installedVersion, "1.0.0");
    assert.equal((await request(window, "/api/skills/backup-fixture-skill/download", {})).status, 200);
    assert.equal((await request(window, "/api/model-connections")).data.connections.find(item => item.reference === modelReference)?.hasApiKey, false);
  } finally { await restored.close(); }
  console.log("桌面备份验收通过，隔离恢复保留 Agent、Workflow、对话、已安装技能和技能仓库，模型密钥已排除。");
}
