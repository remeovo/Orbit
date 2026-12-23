import { execFileSync } from "node:child_process";
import { chmod, copyFile, cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { packager } from "@electron/packager";

if (process.platform !== "darwin") throw new Error("Orbit desktop currently packages on macOS only");
const desktop = fileURLToPath(new URL("../", import.meta.url));
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const output = join(desktop, "dist");
const stage = await mkdtemp(join(tmpdir(), "orbit-desktop-build-"));
try {
  const shell = join(stage, "shell");
  const resources = join(stage, "orbit");
  const manifest = JSON.parse(await readFile(join(desktop, "package.json"), "utf8"));
  await Promise.all([mkdir(join(shell, "src"), { recursive: true }), mkdir(resources)]);
  // 生产依赖保留独立 Node ABI，避免 Electron 重编译 SQLite 和 libSQL 原生模块。
  execFileSync("pnpm", ["--filter", "orbit-desktop", "deploy", "--legacy", "--prod", join(resources, "runtime")], { cwd: repo, stdio: "inherit" });
  // pnpm 的隐式根包自链接指回源码工作区，运行时入口直接从 runtime/src 加载。
  await rm(join(resources, "runtime", "node_modules", ".pnpm", "node_modules", "orbit-desktop"), { force: true });
  await Promise.all([
    cp(join(desktop, "src", "startup"), join(shell, "src", "startup"), { recursive: true }).then(() =>
      copyFile(join(repo, "apps", "web-console", "public", "favicon.svg"), join(shell, "src", "startup", "orbit.svg"))),
    cp(join(repo, "apps", "web-console", "dist"), join(resources, "web"), { recursive: true }),
    cp(join(repo, "skills"), join(resources, "skills"), { recursive: true }),
    cp(join(repo, "registries"), join(resources, "registries"), { recursive: true }),
    copyFile(process.execPath, join(resources, "node")),
    ...["main.mjs", "endpoint.mjs", "window.mjs", "window-placement.mjs", "diagnostics.mjs", "diagnostics-preload.cjs", "desktop-worker.mjs", "service-log.mjs", "workspace-backup.mjs", "workspace-restore.mjs", "workspace-operations.mjs"].map(file => copyFile(join(desktop, "src", file), join(shell, "src", file))),
    writeFile(join(shell, "package.json"), JSON.stringify({ name: "orbit", productName: "Orbit", version: manifest.version, type: "module", main: manifest.main })),
  ]);
  await chmod(join(resources, "node"), 0o755);

  const iconset = join(stage, "orbit.iconset");
  await mkdir(iconset);
  const svg = join(repo, "apps", "web-console", "public", "favicon.svg");
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(size * scale);
      execFileSync("sips", ["-s", "format", "png", "-z", pixels, pixels, svg, "--out", join(iconset, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`)]);
    }
  }
  const icon = join(stage, "orbit.icns");
  execFileSync("iconutil", ["-c", "icns", iconset, "-o", icon]);
  const entitlements = join(stage, "local-entitlements.plist");
  await writeFile(entitlements, '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict/></plist>');
  const [folder] = await packager({
    dir: shell, name: "Orbit", appBundleId: "com.orbit.workbench", platform: "darwin", arch: process.arch,
    electronVersion: manifest.devDependencies.electron, extraResource: [], icon, out: output,
    // pnpm 的相对链接必须跟随应用一起搬移。Packager 的默认资源复制会把它们变成临时目录绝对链接。
    afterCopyExtraResources: [({ buildPath }) => cp(resources, join(buildPath, "Orbit.app", "Contents", "Resources", "orbit"), {
      recursive: true, verbatimSymlinks: true,
    })],
    asar: true, prune: false, overwrite: true, tmpdir: stage,
    // 本机 ad hoc 签名没有 Team ID。开发者签名和分发用的 Hardened Runtime 应在分发流水线配置。
    osxSign: {
      identity: "-", identityValidation: false, preAutoEntitlements: false, preEmbedProvisioningProfile: false,
      continueOnError: false, optionsForFile: () => ({ entitlements, hardenedRuntime: false, timestamp: "none" }),
    },
  });
  const application = join(folder, "Orbit.app");
  execFileSync("codesign", ["--verify", "--deep", "--strict", application], { stdio: "inherit" });
  console.log(application);
} finally {
  await rm(stage, { recursive: true, force: true });
}
