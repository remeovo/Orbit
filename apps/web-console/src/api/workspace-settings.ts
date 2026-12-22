import { isWorkspaceTheme, resolveWorkspaceLanguage, type WorkspaceAppearance, type WorkspaceLanguage } from "@orbit/runtime-contracts";
import { asObject, requestJson, type JsonObject } from "./client";

function appearanceSettings(value: unknown): WorkspaceAppearance {
  const { theme, reduceMotion, language } = asObject(value);
  if (!isWorkspaceTheme(theme)) throw new Error("设置服务返回了无效主题。");
  return { theme, reduceMotion: reduceMotion === true, language: resolveWorkspaceLanguage(language) };
}

/** 读取界面偏好以及服务端是否已有显式主题。 */
export async function fetchWorkspaceAppearance() {
  const response = await requestJson<JsonObject>("/api/settings");
  return { appearance: appearanceSettings(response.settings), themeStored: response.themeStored !== false };
}

/** 只写变更字段。迁移旧浏览器主题时要求服务端尚无设置。 */
export async function updateWorkspaceAppearance(patch: Partial<WorkspaceAppearance> & { expectedTheme?: null; expectedLanguage?: WorkspaceLanguage }) {
  const response = await requestJson<JsonObject>("/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  return appearanceSettings(response.settings);
}
