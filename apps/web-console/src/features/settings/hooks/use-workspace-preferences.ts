import { resolveWorkspaceLanguage, type WorkspaceAppearance, type WorkspaceLanguage } from "@orbit/runtime-contracts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiRequestError } from "../../../api/client";
import { fetchWorkspaceAppearance, updateWorkspaceAppearance } from "../../../api/workspace-settings";
import { getErrorMessage } from "../../../lib/errors/error-factory";
import { getNextTheme, readStoredTheme, writeStoredTheme } from "../lib/theme";

const LANGUAGE_STORAGE_KEY = "orbit:interface-language";
const REDUCED_MOTION_STORAGE_KEY = "orbit:reduce-motion";
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeToSystemMotion(onChange: () => void) {
  const preference = window.matchMedia(REDUCED_MOTION_QUERY);
  preference.addEventListener("change", onChange);
  return () => preference.removeEventListener("change", onChange);
}

function getSystemReducedMotion() {
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/** 设置页、侧栏和主对话共用服务端界面偏好，浏览器保留启动缓存。 */
export function useWorkspacePreferences(preferenceOperationId?: string) {
  const [{ theme, reduceMotion, language }, setAppearance] = useState<WorkspaceAppearance>(() => ({
    theme: typeof window === "undefined" ? "dark" : readStoredTheme(window.localStorage),
    language: resolveWorkspaceLanguage(typeof window === "undefined" ? undefined : window.localStorage.getItem(LANGUAGE_STORAGE_KEY)),
    reduceMotion: typeof window !== "undefined" && window.localStorage.getItem(REDUCED_MOTION_STORAGE_KEY) === "true",
  }));
  const systemReducedMotion = useSyncExternalStore(subscribeToSystemMotion, getSystemReducedMotion, () => false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ source: "read" | "write"; message: string }>();
  const writing = useRef(false);
  const apply = useCallback((saved: WorkspaceAppearance) => {
    setAppearance(saved);
    writeStoredTheme(window.localStorage, saved.theme);
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, saved.language);
    window.localStorage.setItem(REDUCED_MOTION_STORAGE_KEY, String(saved.reduceMotion));
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = language;
  }, [theme, language]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-reduce-motion", reduceMotion);
    return () => root.removeAttribute("data-reduce-motion");
  }, [reduceMotion]);

  useEffect(() => {
    if (saving) return;
    let live = true;
    let latest = 0;
    async function refresh() {
      const request = ++latest;
      const active = () => live && request === latest && !writing.current;
      try {
        const current = await fetchWorkspaceAppearance();
        if (!active()) return;
        let next = current.appearance;
        if (!current.themeStored && readStoredTheme(window.localStorage) === "light") {
          try {
            next = await updateWorkspaceAppearance({ theme: "light", expectedTheme: null });
          } catch (error) {
            if (!(error instanceof ApiRequestError) || error.code !== "SETTINGS_THEME_CONFLICT") throw error;
            next = (await fetchWorkspaceAppearance()).appearance;
          }
        }
        if (!active()) return;
        apply(next);
        setError(previous => previous?.source === "read" ? undefined : previous);
      } catch (error) {
        if (active()) setError(previous => previous?.source === "write" ? previous : { source: "read", message: getErrorMessage(error) });
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => { live = false; window.removeEventListener("focus", refresh); };
  }, [apply, saving, preferenceOperationId]);

  async function save(patch: Parameters<typeof updateWorkspaceAppearance>[0]) {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    setError(undefined);
    try {
      apply(await updateWorkspaceAppearance(patch));
    } catch (error) {
      setError({ source: "write", message: getErrorMessage(error) });
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  return {
    theme, reduceMotion, language, effectiveReducedMotion: reduceMotion || systemReducedMotion, saving, preferenceError: error?.message,
    handleThemeToggle: () => void save({ theme: getNextTheme(theme) }),
    handleLanguageChange: (next: WorkspaceLanguage) => void save({ language: next, expectedLanguage: language }),
    handleReduceMotionChange: (enabled: boolean) => void save({ reduceMotion: enabled }),
  };
}
