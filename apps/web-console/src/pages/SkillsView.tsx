import { Drawer } from "../components/beui/components/motion/drawer";
import { Tabs, TabsList, TabsTrigger } from "../components/beui/components/motion/tabs";
import { AnimatedBadge } from "../components/beui/components/motion/animated-badge";
import { Card, CardHeader, CardTitle, CardDescription, CardAction, CardContent, CardFooter } from "../components/beui/components/motion/card";
import { Button } from "../components/beui/components/motion/button/base";
import { WorkspaceSelect } from "../components/controls/WorkspaceSelect";
import { fetchLocalSkillPackage } from "../api/skills";
import { SkillPackageEditor } from "../features/skills/components/SkillPackageEditor";
import { SkillZipDownload } from "../features/skills/components/SkillZipDownload";
import { SkillPublishForm } from "../features/skills/components/SkillPublishForm";
import { useState, useEffect } from "react";
import {
  BarChart3,
  BrainCircuit,
  Code2,
  Download,
  FileText,
  Image,
  Server,
  ShieldCheck,
  Terminal,
  X,
  Boxes,
  Plus,
  RefreshCw,
} from "lucide-react";
import type { AgentProfile, SkillAuditEvent, SkillPackageInput, SkillRegistryItem } from "../api/index";

/** Pick an icon based on skill category keywords. */
function skillIcon(category: string): typeof Code2 {
  const c = category.toLowerCase();
  if (/代码|开发|编程|code|dev/i.test(c)) return Code2;
  if (/检索|搜索|search|web/i.test(c)) return Terminal;
  if (/文档|pdf|file|doc|read/i.test(c)) return FileText;
  if (/数据|data|sql|analy/i.test(c)) return BarChart3;
  if (/图像|图片|image|创意|gen|ai/i.test(c)) return Image;
  if (/记忆|memory|context|运行时|runtime/i.test(c)) return BrainCircuit;
  if (/运维|部署|deploy|ops|server/i.test(c)) return Server;
  return ShieldCheck;
}

/* ── Helpers ──────────────────────────────────────────────── */

function compactNumber(value: number): string {
  return new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function eventTimeLabel(value: number): string {
  if (!value) return "未知时间";
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

function sourceLabel(source: SkillRegistryItem["registrySource"]): string {
  const labels: Record<SkillRegistryItem["registrySource"], string> = {
    official: "Official",
    verified: "Verified",
    community: "Community",
    private: "Private",
    local: "Local",
  };
  return labels[source];
}

function skillActionLabel(skill: SkillRegistryItem): { label: string; primary: boolean } {
  if (skill.status === "updateAvailable") return { label: "升级", primary: true };
  if (skill.installed) return { label: "卸载", primary: false };
  return { label: "安装", primary: false };
}

/** The version this skill itself resolves to (installed version, or its own declared version). */
function displayVersion(skill: SkillRegistryItem): string {
  const v = skill.installed
    ? skill.installedVersion || skill.version
    : skill.version || skill.versions[0];
  return v || "0.0.0";
}

/* ── View ─────────────────────────────────────────────────── */

export function SkillsView({
  active,
  skills,
  agents,
  auditEvents,
  query,
  registryRefreshing,
  uploadOpen,
  onUploadOpenChange,
  onSkillAction,
  onUploadPackage,
  onRefreshRegistry, requestedSkillId, onConsumeSkill, onEvaluate,
}: {
  onEvaluate?: (id: string) => void;
  requestedSkillId?: string; onConsumeSkill?: () => void;
  active: boolean;
  skills: SkillRegistryItem[];
  agents: AgentProfile[];
  auditEvents: SkillAuditEvent[];
  query: string;
  registryRefreshing: boolean;
  uploadOpen: boolean;
  onUploadOpenChange: (open: boolean) => void;
  onSkillAction: (skill: SkillRegistryItem, version: string) => void;
  onUploadPackage: (input: SkillPackageInput, local?: boolean) => Promise<void>;
  onRefreshRegistry: () => void;
}) {
  const [source, setSource] = useState<string>("all");
  const [status, setStatus] = useState<string>("all");
  const [maturity, setMaturity] = useState<string>("all");
  const [openDetailId, setOpenDetailId] = useState<string | null>(null);
  const [downloadVersion, setDownloadVersion] = useState("");
  const [localEditor, setLocalEditor] = useState<"create" | "import">();
  useEffect(() => { if (active && requestedSkillId) { setOpenDetailId(requestedSkillId); onConsumeSkill?.(); } }, [active, requestedSkillId]);
  // Per-skill chosen install version (keyed by skill id); falls back to displayVersion.
  const [installVersions, setInstallVersions] = useState<Record<string, string>>({});

  function installVersionFor(skill: SkillRegistryItem): string {
    const requested = installVersions[skill.id];
    return skill.versions.includes(requested) ? requested : displayVersion(skill);
  }

  const sources = Array.from(new Set(skills.map((s) => s.registrySource)));
  const maturities = Array.from(new Set(skills.map((s) => s.maturity)));

  const statusOptions: { key: string; label: string }[] = [
    { key: "all", label: "全部" },
    { key: "installed", label: "已安装" },
    { key: "updateAvailable", label: "可更新" },
    { key: "available", label: "可下载" },
  ];

  const keyword = query.trim().toLowerCase();
  const filtered = skills.filter((skill) => {
    const haystack = `${skill.id} ${skill.name} ${skill.summary} ${skill.category} ${skill.tags.join(" ")}`.toLowerCase();
    if (keyword && !haystack.includes(keyword)) return false;
    if (source !== "all" && skill.registrySource !== source) return false;
    if (maturity !== "all" && skill.maturity !== maturity) return false;
    if (status === "installed" && !skill.installed) return false;
    if (status === "updateAvailable" && skill.status !== "updateAvailable") return false;
    if (status === "available" && skill.installed) return false;
    return true;
  });

  function statusPill(skill: SkillRegistryItem) {
    if (skill.status === "updateAvailable") return <AnimatedBadge size="sm" status="warning">可更新</AnimatedBadge>;
    if (skill.installed) return <AnimatedBadge size="sm" status="success">已安装</AnimatedBadge>;
    return <AnimatedBadge size="sm" status="neutral">未安装</AnimatedBadge>;
  }

  const sourceItems = [
    { key: "all", label: "全部", count: skills.length },
    ...sources.map((src) => ({ key: src, label: sourceLabel(src), count: skills.filter((s) => s.registrySource === src).length })),
  ];

  const statusItems = statusOptions.map((opt) => ({
    key: opt.key,
    label: opt.label,
    count:
      opt.key === "all"
        ? skills.length
        : opt.key === "installed"
          ? skills.filter((s) => s.installed).length
          : opt.key === "updateAvailable"
            ? skills.filter((s) => s.status === "updateAvailable").length
            : skills.filter((s) => !s.installed).length,
  }));

  const maturityItems = [
    { key: "all", label: "全部", count: skills.length },
    ...maturities.map((m) => ({ key: m, label: m, count: skills.filter((s) => s.maturity === m).length })),
  ];

  const detail = skills.find(skill => skill.id === openDetailId);
  const exportVersion = detail?.versions.includes(downloadVersion) ? downloadVersion : detail?.version;
  useEffect(() => setDownloadVersion(""), [openDetailId]);
  const detailAgents = detail ? agents.filter(agent => agent.skills.some(binding => binding.skillId === detail.id)) : [];
  const detailAudits = detail ? auditEvents.filter(event => event.skillId === detail.id).slice(0, 3) : [];

  return (
    <section className={`view-pad ${active ? "" : "view-hide"}`} data-view="skills">
      <div className="section-head">
        <h1 className="h2">Skills <span className="heading-count">{skills.length}</span></h1>
      </div>
      <div className="orbit-skill-toolbar">
        <Tabs value={status} onValueChange={setStatus} variant="underline">
          <TabsList aria-label="技能状态">
            {statusItems.map(item => <TabsTrigger key={item.key} value={item.key}>{item.label} {item.count}</TabsTrigger>)}
          </TabsList>
        </Tabs>
        <div className="orbit-skill-filters">
          {sourceItems.length > 1 ? <WorkspaceSelect aria-label="来源" value={source} onValueChange={setSource}>
            {sourceItems.map(item => <option key={item.key} value={item.key}>{item.key === "all" ? "全部来源" : item.label} · {item.count}</option>)}
          </WorkspaceSelect> : null}
          {maturityItems.length > 1 ? <WorkspaceSelect aria-label="成熟度" value={maturity} onValueChange={setMaturity}>
            {maturityItems.map(item => <option key={item.key} value={item.key}>{item.key === "all" ? "全部成熟度" : item.label} · {item.count}</option>)}
          </WorkspaceSelect> : null}
          <Button variant="ghost" size="icon" aria-label="刷新技能" title="刷新技能" disabled={registryRefreshing} onClick={onRefreshRegistry}><RefreshCw size={17} /></Button>
          <Button type="button" variant="primary" size="sm" onClick={() => { onUploadOpenChange(false); setLocalEditor("create"); }}>新建 Skill</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => { onUploadOpenChange(false); setLocalEditor("import"); }}>导入技能 ZIP</Button>
          <Button type="button" variant="ghost" size="sm"
            onClick={() => { setLocalEditor(undefined); onUploadOpenChange(true); }}>
            <Plus aria-hidden="true" /> 发布私有技能
          </Button>
        </div>
      </div>
      {registryRefreshing ? <p role="status" className="draft-sub">正在同步技能…</p> : null}
      {active && !uploadOpen && localEditor ? <SkillPackageEditor key={localEditor} mode={localEditor} submitLabel="保存到本机"
        onSave={pack => onUploadPackage(pack, true)} onClose={() => setLocalEditor(undefined)} /> : null}
      <div hidden={!uploadOpen}><SkillPublishForm onPublish={onUploadPackage} onClose={() => onUploadOpenChange(false)} /></div>
      {filtered.length === 0 ? (
        <div className="collection-empty">
          <Boxes size={24} aria-hidden="true" />
          <strong>{skills.length ? "没有匹配的技能" : "暂无技能"}</strong>
          {skills.length ? <Button variant="outline" size="sm" onClick={() => { setStatus("all"); setSource("all"); setMaturity("all"); }}>清除筛选</Button> : null}
        </div>
      ) : (
        <div className="orbit-resource-grid">
          {filtered.map(skill => {
            const Icon = skillIcon(skill.category);
            const version = installVersionFor(skill);
            const switchVersion = skill.sourceType === "custom" && skill.installed && version !== skill.installedVersion;
            return (
              <Card size="compact" key={skill.id} className="orbit-resource-card">
                <CardHeader>
                  <CardTitle as="h2">
                    <Button variant="ghost" size="sm" className="orbit-resource-title" onClick={() => setOpenDetailId(skill.id)}>
                      <Icon size={17} aria-hidden="true" />{skill.name}
                    </Button>
                  </CardTitle>
                  <CardDescription>{sourceLabel(skill.registrySource)} · v{displayVersion(skill)}{skill.deprecated ? " · 已弃用" : ""}</CardDescription>
                  <CardAction>{statusPill(skill)}</CardAction>
                </CardHeader>
                <CardContent className="orbit-resource-description">{skill.summary || skill.description}</CardContent>
                <CardFooter className="orbit-resource-footer">
                  <span>{compactNumber(skill.downloads)} 下载{skill.rating === null ? "" : ` · ★ ${skill.rating.toFixed(1)}`}</span>
                  {skill.versions.length > 0 && (!skill.installed || skill.sourceType === "custom" && skill.versions.length > 1) ? (
                    <WorkspaceSelect aria-label={`${skill.name} 安装版本`} value={version}
                      onValueChange={next => setInstallVersions(current => ({ ...current, [skill.id]: next }))}>
                      {skill.versions.map(item => <option key={item} value={item}>v{item}</option>)}
                    </WorkspaceSelect>
                  ) : null}
                  <Button variant={skill.status === "updateAvailable" ? "primary" : "outline"} size="sm"
                    onClick={() => onSkillAction(skill, version)}>
                    {skill.status === "updateAvailable" ? <><Download size={15} />升级到 {skill.availableVersion}</> : switchVersion ? `切换到 ${version}` : skillActionLabel(skill).label}
                  </Button>
                </CardFooter>
              </Card>
            );
          })}
        </div>
      )}
      <Drawer open={active && Boolean(detail)} onOpenChange={open => { if (!open) setOpenDetailId(null); }}
        ariaLabel="技能详情" labels={{ close: "关闭技能详情" }} className="orbit-detail-drawer">
        {detail ? (
          <>
            <header className="orbit-drawer-header">
              <h2>{detail.name}</h2>
              {statusPill(detail)}
              <Button variant="ghost" size="icon" aria-label="关闭技能详情" onClick={() => setOpenDetailId(null)}><X size={18} /></Button>
            </header>
            <div className="orbit-drawer-body">
              <p>{detail.description || detail.summary}</p>
              <dl className="orbit-detail-facts">
                <dt>版本</dt><dd>{displayVersion(detail)}</dd>
                <dt>成熟度</dt><dd>{detail.maturity || "未标注"}</dd>
                <dt>权限</dt><dd>{detail.permissions.join("、") || "无声明权限"}</dd>
                <dt>校验</dt><dd>{detail.validationErrors.join("；") || "校验通过"}</dd>
                <dt>SHA-256</dt><dd>{detail.packageSha256 || "未提供"}</dd>
                <dt>使用中的 Agent</dt><dd>{detailAgents.map(agent => agent.name).join("、") || "暂无绑定"}</dd>
              </dl>
              {onEvaluate && <Button variant="outline" size="sm" onClick={() => { setOpenDetailId(null); onEvaluate(detail.id); }}>版本评测</Button>}
              {detail.sourceType === "custom" && exportVersion ? <div className="ag-actions">
                {detail.versions.length > 1 ? <WorkspaceSelect aria-label="下载版本" value={exportVersion} onValueChange={setDownloadVersion}>
                  {detail.versions.map(version => <option key={version} value={version}>v{version}</option>)}
                </WorkspaceSelect> : null}
                <SkillZipDownload key={`${detail.id}:${exportVersion}`} id={detail.id} version={exportVersion}
                  load={signal => fetchLocalSkillPackage(detail.id, exportVersion, signal)} />
              </div> : null}
              <Card size="compact" className="orbit-drawer-card">
                <CardHeader><CardTitle as="h3">最近审计</CardTitle></CardHeader>
                <CardContent>{detailAudits.length ? <ul>{detailAudits.map(event => (
                  <li key={event.id}>{eventTimeLabel(event.at)} · {event.action} · {event.version || "—"}</li>
                ))}</ul> : <p>暂无审计事件</p>}</CardContent>
              </Card>
            </div>
          </>
        ) : null}
      </Drawer>
    </section>
  );
}
