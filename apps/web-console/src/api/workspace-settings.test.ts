import { afterEach, expect, it, vi } from "vitest";
import { fetchWorkspaceTheme, updateWorkspaceTheme } from "./workspace-settings";

afterEach(() => vi.unstubAllGlobals());

it("读取服务端主题和是否已经保存，只有显式未设置才允许迁移", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ ok: true, settings: { theme: "dark" }, themeStored: false }))
    .mockResolvedValueOnce(Response.json({ ok: true, settings: { theme: "light" } }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(fetchWorkspaceTheme()).resolves.toEqual({ theme: "dark", stored: false });
  await expect(fetchWorkspaceTheme()).resolves.toEqual({ theme: "light", stored: true });
  expect(fetchMock.mock.calls.every(([url]) => url === "/api/settings")).toBe(true);
});

it("手动切换只修改主题，迁移旧偏好时检查服务端尚无主题", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ ok: true, settings: { theme: "light" } }))
    .mockResolvedValueOnce(Response.json({ ok: true, settings: { theme: "dark" } }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(updateWorkspaceTheme("light", null)).resolves.toBe("light");
  await expect(updateWorkspaceTheme("dark")).resolves.toBe("dark");
  expect(fetchMock.mock.calls.map(([, request]) => ({ method: request.method, body: JSON.parse(request.body) }))).toEqual([
    { method: "PATCH", body: { theme: "light", expectedTheme: null } },
    { method: "PATCH", body: { theme: "dark" } },
  ]);
});
