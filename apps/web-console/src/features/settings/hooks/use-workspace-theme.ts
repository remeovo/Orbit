import { useCallback, useEffect, useRef, useState } from "react";
import { ApiRequestError } from "../../../api/client";
import { fetchWorkspaceTheme, updateWorkspaceTheme } from "../../../api/workspace-settings";
import { getErrorMessage } from "../../../lib/errors/error-factory";
import { getNextTheme, readStoredTheme, writeStoredTheme, type ThemeMode } from "../lib/theme";

/** 设置页、侧栏和主对话共用服务端主题，浏览器保留启动时使用的缓存。 */
export function useWorkspaceTheme(themeOperationId?: string) {
  const [theme, setTheme] = useState<ThemeMode>(() => typeof window === "undefined" ? "dark" : readStoredTheme(window.localStorage));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ source: "read" | "write"; message: string }>();
  const writing = useRef(false);
  const apply = useCallback((saved: ThemeMode) => {
    setTheme(saved);
    writeStoredTheme(window.localStorage, saved);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (saving) return;
    let live = true;
    let latest = 0;
    async function refresh() {
      const request = ++latest;
      const active = () => live && request === latest && !writing.current;
      try {
        const current = await fetchWorkspaceTheme();
        if (!active()) return;
        let next = current.theme;
        if (!current.stored && readStoredTheme(window.localStorage) === "light") {
          try {
            next = await updateWorkspaceTheme("light", null);
          } catch (error) {
            if (!(error instanceof ApiRequestError) || error.code !== "SETTINGS_THEME_CONFLICT") throw error;
            next = (await fetchWorkspaceTheme()).theme;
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
  }, [apply, saving, themeOperationId]);

  async function handleThemeToggle() {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    setError(undefined);
    try {
      apply(await updateWorkspaceTheme(getNextTheme(theme)));
    } catch (error) {
      setError({ source: "write", message: getErrorMessage(error) });
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  return { theme, handleThemeToggle, themeError: error?.message };
}
