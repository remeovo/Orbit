import { workspaceSettingsMessages as messages } from "../features/settings/lib/workspace-messages";
import { useMessages } from "../components/beui/lib/i18n";
import { Switch } from "../components/beui/components/motion/switch";
import { Tabs, TabsList, TabsTrigger } from "../components/beui/components/motion/tabs";
import { Button } from "../components/beui/components/motion/button/base";
import { Input } from "../components/beui/components/motion/input";
import type { WorkspaceLanguage } from "@orbit/runtime-contracts";
import { Settings, SlidersHorizontal, UserRound, Cpu } from "lucide-react";
import { ModelConnectionsPanel } from "../features/settings/components/ModelConnectionsPanel";
import "../features/settings/styles/models.css";
import type { HealthStatus, UserProfile } from "../api/index";
import type { SettingsSection } from "../features/settings/lib/settings-route";
import type { ThemeMode } from "../features/settings/lib/theme";

export function SettingsView({
  active,
  activeSection,
  health,
  sessionCount,
  streamState,
  theme,
  reduceMotion,
  language,
  onLanguageChange,
  savingPreferences,
  onReduceMotionChange,
  editingProfile,
  profile,
  profileDraft,
  onBack,
  onCancelProfileEdit,
  onProfileDraftChange,
  onSaveProfile,
  onSectionChange,
  onToggleProfileEdit,
  onThemeToggle,
  onOpenAgent,
}: {
  onOpenAgent?: (id: string) => void;
  active: boolean;
  activeSection: SettingsSection;
  health: HealthStatus | null;
  sessionCount: number;
  streamState: "connecting" | "connected" | "disconnected";
  theme: ThemeMode;
  reduceMotion: boolean;
  language: WorkspaceLanguage;
  onLanguageChange: (language: WorkspaceLanguage) => void;
  savingPreferences: boolean;
  onReduceMotionChange: (enabled: boolean) => void;
  editingProfile: boolean;
  profile: UserProfile;
  profileDraft: UserProfile;
  onBack: () => void;
  onCancelProfileEdit: () => void;
  onProfileDraftChange: (profile: UserProfile) => void;
  onSaveProfile: () => void;
  onSectionChange: (section: SettingsSection) => void;
  onToggleProfileEdit: () => void;
  onThemeToggle: () => void;
}) {
  const t = useMessages("workspaceSettings", messages);
  const navItems: { section: SettingsSection; label: string; icon: typeof UserRound }[] = [
    { section: "profile", label: t("profile"), icon: UserRound },
    { section: "preferences", label: t("preferences"), icon: SlidersHorizontal },
    { section: "models", label: t("models"), icon: Cpu },
    { section: "system", label: t("system"), icon: Settings },
  ];

  return (
    <section className={`view-pad ${active ? "" : "view-hide"}`} data-view="settings">
      <div className="set">
        <Tabs value={activeSection} onValueChange={onSectionChange} variant="underline">
          <TabsList className="settings-tab-list" aria-label={t("sections")}>
            {navItems.map(({ section, label, icon: Icon }) => (
              <TabsTrigger
                key={section}
                value={section}
                icon={<Icon size={16} aria-hidden="true" />}
                indicatorClassName="settings-tab-indicator"
                id={`settings-tab-${section}`}
                aria-controls="settings-panel"
              >
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="set-panel" role="tabpanel" id="settings-panel" aria-labelledby={`settings-tab-${activeSection}`}>
          <h2 className="h2">
            {t(`${activeSection}Title`)}
          </h2>
          <p className="sub">
            {t(`${activeSection}Description`)}
          </p>

          {activeSection === "profile" ? (
            <div className="set-card">
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <span className="icon-box" style={{ width: 48, height: 48 }} aria-hidden="true">
                  <UserRound aria-hidden="true" />
                </span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 15, fontWeight: 650 }}>{editingProfile ? profileDraft.displayName || t("unnamed") : profile.displayName}</div>
                  <div style={{ fontSize: 12.5, color: "var(--text-muted)", fontFamily: "var(--ff-mono)" }}>
                    {editingProfile ? profileDraft.description : profile.description}
                  </div>
                </div>
                <Button type="button" className="btn btn-ghost btn-sm" variant="outline" size="sm" onClick={onToggleProfileEdit}>
                  {editingProfile ? t("done") : t("edit")}
                </Button>
              </div>

              <div className="field" style={{ marginTop: 18 }}>
                <label htmlFor="workspace-profile-name">{t("nickname")}</label>
                <Input
                  classNames={{ field: "workspace-input-field", input: "" }}
                  id="workspace-profile-name"
                  value={profileDraft.displayName}
                  disabled={!editingProfile}
                  onChange={(nextValue) => onProfileDraftChange({ ...profileDraft, displayName: nextValue })}
                />
              </div>
              <div className="field">
                <label htmlFor="workspace-profile-description">{t("description")}</label>
                <textarea
                  className="input"
                  id="workspace-profile-description"
                  value={profileDraft.description}
                  disabled={!editingProfile}
                  onChange={(e) => onProfileDraftChange({ ...profileDraft, description: e.target.value })}
                />
              </div>
              {editingProfile ? (
                <div style={{ display: "flex", gap: 10 }}>
                  <Button type="button" className="btn btn-primary btn-sm" variant="primary" size="sm" onClick={onSaveProfile}>
                    {t("save")}
                  </Button>
                  <Button type="button" className="btn btn-ghost btn-sm" variant="outline" size="sm" onClick={onCancelProfileEdit}>
                    {t("cancel")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {activeSection === "preferences" ? (
            <div className="set-card settings-preferences">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 0", borderBottom: "1px solid var(--border-subtle)" }}>
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--text-main)" }}>{t("theme")}</div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>{t("colors")}</div>
                </div>
                <div className="seg">
                  <Button variant="ghost" size="sm" aria-pressed={theme === "dark"} className={theme === "dark" ? "on" : ""} onClick={() => theme !== "dark" && onThemeToggle()}>
                    {t("dark")}
                  </Button>
                  <Button variant="ghost" size="sm" aria-pressed={theme === "light"} className={theme === "light" ? "on" : ""} onClick={() => theme !== "light" && onThemeToggle()}>
                    {t("light")}
                  </Button>
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 0", borderBottom: "1px solid var(--border-subtle)" }}>
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--text-main)" }}>{t("language")}</div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>{t("languageScope")}</div>
                </div>
                <div className="seg">
                  <Button variant="ghost" size="sm" aria-disabled={savingPreferences} aria-pressed={language === "zh-CN"} className={language === "zh-CN" ? "on" : ""} onClick={() => !savingPreferences && language !== "zh-CN" && onLanguageChange("zh-CN")}>
                    <span lang="zh-CN">中文</span>
                  </Button>
                  <Button variant="ghost" size="sm" aria-disabled={savingPreferences} aria-pressed={language === "en-US"} className={language === "en-US" ? "on" : ""} onClick={() => !savingPreferences && language !== "en-US" && onLanguageChange("en-US")}>
                    <span lang="en-US">English</span>
                  </Button>
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 0" }}>
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--text-main)" }}>{t("motion")}</div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>{t("motionDescription")}</div>
                </div>
                <Switch ariaLabel={t("motion")} checked={reduceMotion} pending={savingPreferences} onCheckedChange={onReduceMotionChange} />
              </div>
            </div>
          ) : null}

          {activeSection === "models" ? <ModelConnectionsPanel onOpenAgent={onOpenAgent} /> : null}
          {activeSection === "system" ? (
            <div className="set-card">
              <div className="kv">
                <span className="k">{t("runtimeHealth")}</span>
                <span className="pill green">
                  <span className="d" /> {health?.ok ? t("healthy") : t("unhealthy")}
                </span>
              </div>
              <div className="kv">
                <span className="k">{t("bff")}</span>
                <span className="pill green">
                  <span className="d" /> {health?.bffStatus ?? "unknown"}
                </span>
              </div>
              <div className="kv">
                <span className="k">{t("sse")}</span>
                <span className="pill green">
                  <span className="d" /> {t(streamState)}
                </span>
              </div>
              <div className="kv">
                <span className="k">{t("sessionCount")}</span>
                <span className="v">{sessionCount}</span>
              </div>
              <div className="kv">
                <span className="k">{t("storage")}</span>
                <span className="v">~/.orbit</span>
              </div>
              <div className="kv" style={{ borderBottom: 0 }}>
                <span className="k">{t("approvals")}</span>
                <span className="pill green">
                  <span className="d" /> {t("enabled")}
                </span>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
