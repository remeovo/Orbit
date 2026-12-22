import { afterEach, expect, it, vi } from "vitest";
import { fetchWorkspaceAppearance, updateWorkspaceAppearance } from "./workspace-settings";

afterEach(() => vi.unstubAllGlobals());

it("读取界面偏好和主题迁移状态，旧设置默认跟随设备动效偏好", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ ok: true, settings: { theme: "dark" }, themeStored: false }))
    .mockResolvedValueOnce(Response.json({ ok: true, settings: { theme: "light", reduceMotion: true, language: "zh-CN" } }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(fetchWorkspaceAppearance()).resolves.toEqual({ appearance: { theme: "dark", reduceMotion: false, language: "zh-CN" }, themeStored: false });
  await expect(fetchWorkspaceAppearance()).resolves.toEqual({ appearance: { theme: "light", reduceMotion: true, language: "zh-CN" }, themeStored: true });
  expect(fetchMock.mock.calls.every(([url]) => url === "/api/settings")).toBe(true);
});

it("主题迁移检查原值，手动更新只发送目标字段并保留布尔 false", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ ok: true, settings: { theme: "light", reduceMotion: false, language: "zh-CN" } }))
    .mockResolvedValueOnce(Response.json({ ok: true, settings: { theme: "dark", reduceMotion: true, language: "zh-CN" } }))
    .mockResolvedValueOnce(Response.json({ ok: true, settings: { theme: "dark", reduceMotion: false, language: "zh-CN" } }))
    .mockResolvedValueOnce(Response.json({ ok: true, settings: { theme: "dark", reduceMotion: false, language: "en" } }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(updateWorkspaceAppearance({ theme: "light", expectedTheme: null })).resolves.toEqual({ theme: "light", reduceMotion: false, language: "zh-CN" });
  await expect(updateWorkspaceAppearance({ theme: "dark" })).resolves.toEqual({ theme: "dark", reduceMotion: true, language: "zh-CN" });
  await expect(updateWorkspaceAppearance({ reduceMotion: false })).resolves.toEqual({ theme: "dark", reduceMotion: false, language: "zh-CN" });
  await expect(updateWorkspaceAppearance({ language: "en-US", expectedLanguage: "zh-CN" })).resolves.toEqual({ theme: "dark", reduceMotion: false, language: "en-US" });
  expect(fetchMock.mock.calls.map(([, request]) => ({ method: request.method, body: JSON.parse(request.body) }))).toEqual([
    { method: "PATCH", body: { theme: "light", expectedTheme: null } },
    { method: "PATCH", body: { theme: "dark" } },
    { method: "PATCH", body: { reduceMotion: false } },
    { method: "PATCH", body: { language: "en-US", expectedLanguage: "zh-CN" } },
  ]);
});
