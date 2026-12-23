import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";

const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const image = fileURLToPath(new URL(`../dist/Orbit-${version}-macos-${process.arch}.dmg`, import.meta.url));
const root = await mkdtemp(join(tmpdir(), "orbit-dmg-install-"));
const mount = join(root, "mount");
const installed = join(root, "Installed Applications", "Orbit.app");
const profile = join(root, "profile");
let mounted = false;
let app;
try {
  await mkdir(mount);
  await mkdir(join(root, "Installed Applications"));
  execFileSync("hdiutil", ["attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount, image], { stdio: "inherit" });
  mounted = true;
  try {
    assert.deepEqual((await readdir(mount)).filter(name => !name.startsWith(".")).sort(), ["Applications", "Orbit.app"]);
    assert.equal(await readlink(join(mount, "Applications")), "/Applications");
    execFileSync("ditto", [join(mount, "Orbit.app"), installed], { stdio: "inherit" });
  } finally {
    execFileSync("hdiutil", ["detach", mount], { stdio: "inherit" });
    mounted = false;
  }
  execFileSync("codesign", ["--verify", "--deep", "--strict", installed], { stdio: "inherit" });
  app = await electron.launch({ executablePath: join(installed, "Contents", "MacOS", "Orbit"), args: [`--user-data-dir=${profile}`], timeout: 30_000 });
  const page = await app.firstWindow();
  await page.getByRole("textbox", { name: "消息", exact: true }).waitFor({ timeout: 25_000 });
  assert.deepEqual(await app.evaluate(({ app }) => [app.getVersion(), app.getPath("userData")]), [version, profile]);
  const serviceState = await page.evaluate(async () => {
    const [ready, catalog] = await Promise.all([fetch("/api/readyz"), fetch("/api/skills")]);
    return { ready: ready.ok && (await ready.json()).ready, skills: catalog.ok && (await catalog.json()).skills.map(skill => skill.id) };
  });
  assert.equal(serviceState.ready, true);
  assert.ok(serviceState.skills.includes("remote-prd-review"));
  console.log("Orbit DMG 安装验收通过。弹出镜像后，应用签名、工作台、本机 Runtime 和技能目录均正常。");
} catch (error) {
  const log = await readFile(join(profile, "services.log"), "utf8").catch(() => "");
  if (log) console.error(log);
  throw error;
} finally {
  try { await app?.close(); }
  finally { if (!mounted) await rm(root, { recursive: true, force: true }); }
}
