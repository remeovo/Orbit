import { isWorkspaceTheme, resolveWorkspaceLanguage, WORKSPACE_LANGUAGES, type WorkspaceAppearance } from "@orbit/runtime-contracts";
import { Inject, Injectable } from "@nestjs/common";
import { LocalStoreService } from "../storage/local-store.service.js";

export type WebSettings = Omit<WorkspaceAppearance, "language"> & {
  language: string;
  shortcutHints: boolean;
  markdownRendering: boolean;
};

export const defaultWebSettings: WebSettings = {
  theme: "dark",
  reduceMotion: false,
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
    reduceMotion: typeof record.reduceMotion === "boolean" ? record.reduceMotion : defaultWebSettings.reduceMotion,
    language: typeof record.language === "string" && record.language.trim() ? record.language.trim() : defaultWebSettings.language,
    shortcutHints: typeof record.shortcutHints === "boolean" ? record.shortcutHints : defaultWebSettings.shortcutHints,
    markdownRendering: typeof record.markdownRendering === "boolean" ? record.markdownRendering : defaultWebSettings.markdownRendering,
  };
}

/** 界面偏好无效或写入时已被其他入口更新。 */
export class SettingsError extends Error {
  constructor(readonly code: "SETTINGS_THEME_INVALID" | "SETTINGS_THEME_CONFLICT" | "SETTINGS_MOTION_INVALID" | "SETTINGS_MOTION_CONFLICT" | "SETTINGS_LANGUAGE_INVALID" | "SETTINGS_LANGUAGE_CONFLICT",
    message: string, readonly status: 400 | 409) { super(message); }
}

@Injectable()
export class SettingsService {
  constructor(@Inject(LocalStoreService) private readonly store: LocalStoreService) {}

  async getSettings() {
    const stored = settingsRecord(await this.store.readSection("settings", {}));
    return { settings: normalizeWebSettings(stored), themeStored: isWorkspaceTheme(stored.theme) };
  }

  async patchSettings(input: unknown): Promise<WebSettings> {
    const { expectedTheme, expectedReduceMotion, expectedLanguage, ...patch } = settingsRecord(input);
    const writesTheme = Object.hasOwn(patch, "theme");
    if ((writesTheme && !isWorkspaceTheme(patch.theme)) || (expectedTheme !== undefined && (!writesTheme || expectedTheme !== null && !isWorkspaceTheme(expectedTheme)))) {
      throw new SettingsError("SETTINGS_THEME_INVALID", "主题只能选择深色或浅色。", 400);
    }
    const writesMotion = Object.hasOwn(patch, "reduceMotion");
    if ((writesMotion && typeof patch.reduceMotion !== "boolean") || (expectedReduceMotion !== undefined && (!writesMotion || typeof expectedReduceMotion !== "boolean"))) {
      throw new SettingsError("SETTINGS_MOTION_INVALID", "减少动效只能开启或关闭。", 400);
    }
    // 带原值的界面操作使用产品支持的语言集，旧调用仍可保存已有语言代码。
    if (expectedLanguage !== undefined && (!WORKSPACE_LANGUAGES.some(language => language === patch.language)
      || !WORKSPACE_LANGUAGES.some(language => language === expectedLanguage))) {
      throw new SettingsError("SETTINGS_LANGUAGE_INVALID", "界面语言只能选择简体中文或 English。", 400);
    }
    const saved = await this.store.updateSection<Partial<WebSettings>>("settings", {}, stored => {
      const current = normalizeWebSettings(stored);
      const themeStored = isWorkspaceTheme(settingsRecord(stored).theme);
      // null 仅允许浏览器在还没有保存主题时迁移本地偏好。
      if (expectedTheme === null ? themeStored : expectedTheme !== undefined && current.theme !== expectedTheme) {
        throw new SettingsError("SETTINGS_THEME_CONFLICT", "主题已更新，请重新读取后再修改。", 409);
      }
      if (expectedReduceMotion !== undefined && current.reduceMotion !== expectedReduceMotion) {
        throw new SettingsError("SETTINGS_MOTION_CONFLICT", "减少动效设置已更新，请重新读取后再修改。", 409);
      }
      if (expectedLanguage !== undefined && resolveWorkspaceLanguage(current.language) !== expectedLanguage) {
        throw new SettingsError("SETTINGS_LANGUAGE_CONFLICT", "界面语言已更新，请重新读取后再修改。", 409);
      }
      const { theme, ...other } = normalizeWebSettings({ ...current, ...patch });
      return themeStored || writesTheme ? { theme, ...other } : other;
    });
    return normalizeWebSettings(saved);
  }
}
