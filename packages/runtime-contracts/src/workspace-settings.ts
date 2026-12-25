/** 个人工作台支持的主题值。 */
export const WORKSPACE_THEMES = ["dark", "light"] as const;
export type WorkspaceTheme = typeof WORKSPACE_THEMES[number];

/** 当前工作台提供的界面语言。 */
export const WORKSPACE_LANGUAGES = ["zh-CN", "en-US"] as const;
export type WorkspaceLanguage = typeof WORKSPACE_LANGUAGES[number];

/** 把旧的语言代码映射到支持的界面语言。 */
export function resolveWorkspaceLanguage(value: unknown): WorkspaceLanguage {
  return typeof value === "string" && /^en(?:-|$)/i.test(value.trim()) ? "en-US" : "zh-CN";
}

/** 本地工作台支持跨页面同步的界面偏好。 */
export type WorkspaceAppearance = { theme: WorkspaceTheme; reduceMotion: boolean; language: WorkspaceLanguage };

/** 校验设置接口或本地缓存中的主题值。 */
export function isWorkspaceTheme(value: unknown): value is WorkspaceTheme {
  return value === "dark" || value === "light";
}
