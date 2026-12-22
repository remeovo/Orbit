import { isWorkspaceTheme, type WorkspaceTheme } from "@orbit/runtime-contracts";
import { asObject, requestJson, type JsonObject } from "./client";

/** 读取主题以及服务端是否已有显式设置。 */
export async function fetchWorkspaceTheme() {
  const response = await requestJson<JsonObject>("/api/settings");
  const { theme } = asObject(response.settings);
  if (!isWorkspaceTheme(theme)) throw new Error("设置服务返回了无效主题。");
  return { theme, stored: response.themeStored !== false };
}

/** 手动切换主题，或在服务端尚无设置时迁移旧浏览器偏好。 */
export async function updateWorkspaceTheme(theme: WorkspaceTheme, expectedTheme?: null) {
  const response = await requestJson<JsonObject>("/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ theme, expectedTheme }),
  });
  const saved = asObject(response.settings).theme;
  if (!isWorkspaceTheme(saved)) throw new Error("设置服务返回了无效主题。");
  return saved;
}
