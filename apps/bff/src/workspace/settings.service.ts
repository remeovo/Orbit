import { isWorkspaceTheme, type WorkspaceTheme } from "@orbit/runtime-contracts";
import { Inject, Injectable } from "@nestjs/common";
import { LocalStoreService } from "../storage/local-store.service.js";

export type WebSettings = {
  theme: WorkspaceTheme;
  language: string;
  shortcutHints: boolean;
  markdownRendering: boolean;
};

export const defaultWebSettings: WebSettings = {
  theme: "dark",
  language: "zh-CN",
  shortcutHints: true,
  markdownRendering: true,
};

function settingsRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function normalizeWebSettings(value: unknown): WebSettings {
  const record = settingsRecord(value);
  return {
    theme: isWorkspaceTheme(record.theme) ? record.theme : defaultWebSettings.theme,
    language: typeof record.language === "string" && record.language.trim() ? record.language.trim() : defaultWebSettings.language,
    shortcutHints: typeof record.shortcutHints === "boolean" ? record.shortcutHints : defaultWebSettings.shortcutHints,
    markdownRendering: typeof record.markdownRendering === "boolean" ? record.markdownRendering : defaultWebSettings.markdownRendering,
  };
}

/** 主题无效或写入时已被其他入口更新。 */
export class SettingsError extends Error {
  constructor(readonly code: "SETTINGS_THEME_INVALID" | "SETTINGS_THEME_CONFLICT", message: string, readonly status: 400 | 409) { super(message); }
}

@Injectable()
export class SettingsService {
  constructor(@Inject(LocalStoreService) private readonly store: LocalStoreService) {}

  async getSettings() {
    const stored = settingsRecord(await this.store.readSection("settings", {}));
    return { settings: normalizeWebSettings(stored), themeStored: isWorkspaceTheme(stored.theme) };
  }

  async patchSettings(input: unknown): Promise<WebSettings> {
    const { expectedTheme, ...patch } = settingsRecord(input);
    const writesTheme = Object.hasOwn(patch, "theme");
    if ((writesTheme && !isWorkspaceTheme(patch.theme)) || (expectedTheme !== undefined && (!writesTheme || expectedTheme !== null && !isWorkspaceTheme(expectedTheme)))) {
      throw new SettingsError("SETTINGS_THEME_INVALID", "主题只能选择深色或浅色。", 400);
    }
    const saved = await this.store.updateSection<Partial<WebSettings>>("settings", {}, stored => {
      const current = normalizeWebSettings(stored);
      const themeStored = isWorkspaceTheme(settingsRecord(stored).theme);
      // null 仅允许浏览器在还没有保存主题时迁移本地偏好。
      if (expectedTheme === null ? themeStored : expectedTheme !== undefined && current.theme !== expectedTheme) {
        throw new SettingsError("SETTINGS_THEME_CONFLICT", "主题已更新，请重新读取后再修改。", 409);
      }
      const { theme, ...other } = normalizeWebSettings({ ...current, ...patch });
      return themeStored || writesTheme ? { theme, ...other } : other;
    });
    return normalizeWebSettings(saved);
  }
}
