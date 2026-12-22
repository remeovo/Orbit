import { getErrorMessage } from "../../../lib/errors/error-factory";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  defaultUserProfile,
  fetchProfile,
  updateProfile,
  type UserProfile,
} from "../../../api/index";
import {
  getNextTheme,
  readStoredTheme,
  writeStoredTheme,
  type ThemeMode,
} from "../lib/theme";

/** 管理个人资料编辑和主题偏好。 */
export function useProfile(setError: (error: string | null) => void, profileVisible = false) {
  const [profile, setProfile] = useState<UserProfile>(defaultUserProfile);
  const [profileDraft, setProfileDraft] = useState<UserProfile>(profile);
  const [editingProfile, setEditingProfile] = useState(false);
  const editingBase = useRef(profile);
  const refreshGeneration = useRef(0);
  const wasVisible = useRef(profileVisible);
  const [theme, setTheme] = useState<ThemeMode>(() =>
    typeof window === "undefined"
      ? "dark"
      : readStoredTheme(window.localStorage),
  );

  const refreshProfile = useCallback(async () => {
    const generation = ++refreshGeneration.current;
    const nextProfile = await fetchProfile();
    if (generation === refreshGeneration.current) setProfile(nextProfile);
  }, []);

  useEffect(() => {
    const entering = profileVisible && !wasVisible.current;
    wasVisible.current = profileVisible;
    if (entering) void refreshProfile().catch(error => setError(getErrorMessage(error)));
  }, [profileVisible, refreshProfile, setError]);

  function handleThemeToggle(): void {
    setTheme((current) => {
      const next = getNextTheme(current);
      writeStoredTheme(window.localStorage, next);
      return next;
    });
  }

  function toggleProfileEdit(): void {
    if (editingProfile) {
      cancelProfileEdit();
      return;
    }
    editingBase.current = profile;
    setProfileDraft(profile);
    setEditingProfile(true);
  }

  function cancelProfileEdit(): void {
    setError(null);
    setEditingProfile(false);
    void refreshProfile().catch(error => setError(getErrorMessage(error)));
  }

  async function saveProfile(): Promise<void> {
    try {
      const patch: Partial<UserProfile> = {};
      const expected: Partial<UserProfile> = {};
      for (const field of ["displayName", "description"] as const) {
        const original = editingBase.current[field];
        if (profileDraft[field] === original) continue;
        patch[field] = profileDraft[field];
        expected[field] = original;
      }
      if (Object.keys(patch).length) {
        const nextProfile = await updateProfile(patch, expected);
        refreshGeneration.current++;
        setProfile(nextProfile);
      }
      setEditingProfile(false);
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return {
    profile,
    profileDraft: editingProfile ? profileDraft : profile,
    setProfileDraft,
    editingProfile,
    theme,
    refreshProfile,
    handleThemeToggle,
    toggleProfileEdit,
    cancelProfileEdit,
    saveProfile,
  };
}
