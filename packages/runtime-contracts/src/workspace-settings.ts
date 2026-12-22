/** 个人工作台支持的主题值。 */
export const WORKSPACE_THEMES = ["dark", "light"] as const;
export type WorkspaceTheme = typeof WORKSPACE_THEMES[number];

/** 校验设置接口或本地缓存中的主题值。 */
export function isWorkspaceTheme(value: unknown): value is WorkspaceTheme {
  return value === "dark" || value === "light";
}
