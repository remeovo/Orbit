import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rename, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") throw new Error("Orbit DMG packaging requires macOS");
const desktop = fileURLToPath(new URL("../", import.meta.url));
const output = join(desktop, "dist");
const application = join(output, `Orbit-darwin-${process.arch}`, "Orbit.app");
const { version } = JSON.parse(await readFile(join(desktop, "package.json"), "utf8"));
const image = `Orbit-${version}-macos-${process.arch}.dmg`;
await access(application).catch(error => {
  if (error.code === "ENOENT") throw new Error("请先运行 pnpm build:desktop，生成 Orbit.app。", { cause: error });
  throw error;
});
const bundleVersion = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleShortVersionString", join(application, "Contents", "Info.plist")], { encoding: "utf8" }).trim();
if (bundleVersion !== version) throw new Error(`Orbit.app 版本为 ${bundleVersion}，请先构建 ${version}。`);
execFileSync("codesign", ["--verify", "--deep", "--strict", application], { stdio: "inherit" });

const stage = await mkdtemp(join(output, ".orbit-dmg-"));
try {
  const content = join(stage, "content");
  const temporaryImage = join(stage, image);
  await mkdir(content);
  // ditto 保留签名资源、可执行权限和运行时的相对链接。
  execFileSync("ditto", [application, join(content, "Orbit.app")], { stdio: "inherit" });
  await symlink("/Applications", join(content, "Applications"));
  execFileSync("hdiutil", ["create", "-volname", "Orbit", "-fs", "HFS+", "-format", "UDZO", "-srcfolder", content, temporaryImage], { stdio: "inherit" });
  execFileSync("hdiutil", ["verify", temporaryImage], { stdio: "inherit" });
  // 仅替换已通过系统校验的成品，失败时保留此前生成的镜像。
  await rename(temporaryImage, join(output, image));
  console.log(join(output, image));
} finally {
  await rm(stage, { recursive: true, force: true });
}
