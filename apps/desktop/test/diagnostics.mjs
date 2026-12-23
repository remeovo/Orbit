import assert from "node:assert/strict";
import { join } from "node:path";

/** 驱动真实桌面页面与 IPC，在系统打开边界记录目标，避免弹出 Finder 或文本编辑器。 */
export async function verifyDesktopDiagnostics(app, page, profile) {
  const requestedPaths = await app.evaluateHandle(({ shell }) => {
    const paths = [];
    const original = shell.openPath;
    shell.openPath = async path => { paths.push(path); return paths.length === 3 ? "System error" : ""; };
    return { paths, restore: () => { shell.openPath = original; } };
  });
  const workspace = join(profile, "workspace");
  const log = join(profile, "services.log");
  const origin = new URL(page.url()).origin;
  try {
    await page.goto(`${origin}/studio#settings/system`);
    const panel = page.getByRole("region", { name: "系统诊断", exact: true });
    await panel.getByText(workspace, { exact: true }).waitFor();
    await panel.getByText(log, { exact: true }).waitFor();
    await panel.getByText("BFF 可用", { exact: true }).waitFor();
    await panel.getByText("Runtime 就绪", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "打开数据目录", exact: true }).click();
    await panel.getByRole("button", { name: "打开日志", exact: true }).click();
    assert.deepEqual(await app.evaluate((_electron, result) => result.paths, requestedPaths), [workspace, log]);
    await panel.getByRole("button", { name: "打开日志", exact: true }).click();
    await panel.getByRole("alert").getByText("无法打开日志。", { exact: true }).waitFor();

    await page.route("**/api/readyz", route => route.fulfill({ status: 503, json: { ok: false, ready: false } }));
    await panel.getByRole("button", { name: "重新检查", exact: true }).click();
    await panel.getByText("Runtime 未就绪", { exact: true }).waitFor();
    await panel.getByText("BFF 可用", { exact: true }).waitFor();
    await page.unroute("**/api/readyz");
    await page.route("**/api/healthz", route => route.abort("connectionfailed"));
    await panel.getByRole("button", { name: "重新检查", exact: true }).click();
    await panel.getByText("BFF 无法连接", { exact: true }).waitFor();
    await panel.getByText("Runtime 状态未知", { exact: true }).waitFor();
    await page.unroute("**/api/healthz");

    const events = "**/api/events/stream?*";
    await page.route(events, route => route.abort("connectionfailed"));
    await page.reload();
    const disconnected = panel.getByText("未连接", { exact: true });
    await disconnected.waitFor();
    assert.match(await disconnected.getAttribute("class"), /\bred\b/);
    await page.unroute(events);

    await page.goto(`${origin}/about`);
    assert.equal(await page.evaluate(() => typeof window.orbitDesktopDiagnostics), "undefined");
  } finally {
    await app.evaluate((_electron, result) => result.restore(), requestedPaths);
    await requestedPaths.dispose();
    await page.goto(`${origin}/studio`);
  }
}
