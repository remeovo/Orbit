import { ApiRequestError } from "../api/client";
import { SkillPackageEditor } from "../features/skills/components/SkillPackageEditor";
import { WorkspaceDisclosure } from "../components/controls/WorkspaceDisclosure";
import { WorkspaceJsonUpload } from "../components/controls/WorkspaceJsonUpload";
import { Button } from "../components/beui/components/motion/button/base";
import { WorkspaceSelect } from "../components/controls/WorkspaceSelect";
import { useEffect, useRef, useState } from "react";
import type { BrowserIdentitySession, OrganizationSkillDirectoryFilters, OrganizationSkillVersion, OrganizationTextSkillPackage } from "@orbit/runtime-contracts";
import { skillApi } from "../features/tenant-skills/skills-api";
import { parseSkillPreview } from "../features/tenant-skills/skill-preview";
import { TenantSkillDetail } from "../features/tenant-skills/TenantSkillDetail";
import { TenantSkillDirectory } from "../features/tenant-skills/TenantSkillDirectory";
import { useTenantTask } from "../features/tenant-skills/use-tenant-task";

/** SaaS 说明型技能控制台，不读取本机 Skill Hub 或安装目录。 */
export function TenantSkillsPage({ session, onSessionInvalid, onUse }: {
  session: BrowserIdentitySession; onSessionInvalid: () => void; onUse?: (skill: OrganizationSkillVersion) => void;
}) {
  const { run, busy, error, setError } = useTenantTask(onSessionInvalid);
  const [scope, setScope] = useState<"organization" | "public">("organization");
  const [filters, setFilters] = useState<OrganizationSkillDirectoryFilters>({});
  const [items, setItems] = useState<OrganizationSkillVersion[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<OrganizationTextSkillPackage>();
  const [fileName, setFileName] = useState("");
  const [editorMode, setEditorMode] = useState<"create" | "import">();
  const reads = useRef(0), files = useRef(0);
  const uploaded = useRef<OrganizationSkillVersion>();
  const activeFilters = useRef(filters); activeFilters.current = filters;
  const canRead = session.permissions.includes("skill.read");
  const reload = (append = false) => {
    const generation = ++reads.current; setLoading(true);
    void run(async signal => {
      try {
        const page = await skillApi(session, signal).list(scope, append ? cursor : "", filters);
        if (signal.aborted || generation !== reads.current) return;
        const pin = !append ? uploaded.current : undefined;
        uploaded.current = undefined;
        const versions = pin && !page.items.some(item => item.reference === pin.reference) ? [pin, ...page.items] : page.items;
        setItems(current => append ? [...current, ...versions.filter(item => !current.some(old => old.reference === item.reference))] : versions);
        setCursor(page.nextCursor);
        if (!append) setSelected(current => versions.some(item => item.reference === current) ? current : versions[0]?.reference ?? "");
      } finally { if (!signal.aborted && generation === reads.current) setLoading(false); }
    });
  };
  useEffect(() => { setItems([]); setCursor(undefined); if (canRead) reload(); return () => { reads.current++; files.current++; }; }, [scope, canRead, filters]);
  const openEditor = (mode: "create" | "import") => {
    files.current++; setPreview(undefined); setFileName(""); setError(""); setEditorMode(mode);
  };
  const chooseFile = async (file?: File) => {
    const generation = ++files.current; setPreview(undefined); setFileName(""); setError("");
    if (!file) return;
    try {
      if (file.size > 65_536) throw new Error("技能包 JSON 不能超过 64 KiB。");
      const text = await file.text(); const value = parseSkillPreview(text);
      if (generation === files.current) { setPreview(value); setFileName(file.name); }
    } catch (reason) { if (generation === files.current) setError(reason instanceof Error ? reason.message : "无法读取文件。"); }
  };
  const upload = async (pack: OrganizationTextSkillPackage, signal: AbortSignal) => {
    const result = await skillApi(session, signal).upload(pack);
    if (!signal.aborted) {
      if (activeFilters.current.query || activeFilters.current.status) { uploaded.current = result; setFilters({}); }
      reads.current++; setLoading(false); setItems(current => [result, ...current.filter(item => item.reference !== result.reference)]); setSelected(result.reference);
      files.current++; setPreview(undefined); setFileName("");
    }
  };
  const savePackage = async (pack: OrganizationTextSkillPackage, signal: AbortSignal) => {
    try { await upload(pack, signal); }
    catch (reason) {
      if (!signal.aborted && reason instanceof ApiRequestError && (reason.status === 401 || reason.code === "ORGANIZATION_CONTEXT_CHANGED")) onSessionInvalid();
      throw reason;
    }
  };
  const changed = (value?: OrganizationSkillVersion) => {
    if (filters.status) { reload(); return; }
    if (value) setItems(current => current.map(item => item.reference === value.reference ? value : item));
    else void run(async signal => {
      const latest = await skillApi(session, signal).get(selected);
      if (!signal.aborted) setItems(current => current.map(item => item.reference === latest.reference ? latest : item));
    });
  };
  if (!canRead) return <main className="tenant-entry"><h1>尚无技能访问权限</h1><p>请由组织管理员分配技能角色。</p></main>;
  const value = items.find(item => item.reference === selected);
  return <main className="tenant-layout">
    <aside aria-label="技能版本列表"><h1>技能管理</h1>
      <label>技能来源<WorkspaceSelect aria-label="技能来源" disabled={busy} value={scope} onValueChange={selectedValue => { files.current++; setPreview(undefined); setFileName(""); setEditorMode(undefined); uploaded.current = undefined; setScope(selectedValue as typeof scope); }}><option value="organization">组织私有</option><option value="public">平台公共</option></WorkspaceSelect></label>
      <TenantSkillDirectory items={items} selected={selected} filters={filters} loading={loading} hasMore={Boolean(cursor)} disabled={busy}
        onFilter={next => { if (next.query === filters.query && next.status === filters.status) return; uploaded.current = undefined; setFilters(next); }}
        onSelect={setSelected} onReload={reload} />
    </aside>
    <div>{error ? <p className="tenant-error" role="alert">{error}</p> : null}
      {scope === "organization" && session.permissions.includes("skill.edit") ? <section className="tenant-card" aria-label="添加技能版本"><h2>添加技能版本</h2>
        <p className="tenant-caption">新建或导入说明型技能。保存后由有发布权限的成员发布。</p>
        {editorMode ? <SkillPackageEditor mode={editorMode} submitLabel={editorMode === "create" ? "保存组织草稿" : "保存到组织"}
          organization onSave={savePackage} onClose={() => setEditorMode(undefined)} /> : <>
          <div className="tenant-actions">
            <Button type="button" variant="primary" size="sm" className="tenant-primary" disabled={busy} onClick={() => openEditor("create")}>新建 Skill</Button>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => openEditor("import")}>导入技能 ZIP</Button>
          </div>
          <WorkspaceJsonUpload
            label="选择技能包 JSON"
            sizeLabel="最多 64 KiB"
            maxSize={65_536}
            disabled={busy}
            onFile={file => void chooseFile(file)}
            onTooLarge={() => { files.current++; setPreview(undefined); setFileName(""); setError("技能包 JSON 不能超过 64 KiB。"); }}
          />
          {preview ? <><p>{fileName} · {preview.files.length} 个文件</p>{preview.files.map((file, index) => <WorkspaceDisclosure label={<>{file.path}</>} key={index}><pre>{file.content}</pre></WorkspaceDisclosure>)}
            <Button variant="primary" size="sm" className="tenant-primary" disabled={busy} onClick={() => void run(signal => upload(preview, signal), true)}>上传已预览的版本</Button></> : null}
        </>}
      </section> : null}
      {value ? <TenantSkillDetail key={value.reference} value={value} session={session} onSessionInvalid={onSessionInvalid} onChanged={changed} onUse={onUse} onDerive={value.scope === "organization" && session.permissions.includes("skill.edit") ? savePackage : undefined} /> : <section className="tenant-card"><h2>选择一个技能版本</h2><p>查看正文、比较版本并管理生命周期。</p></section>}
    </div>
  </main>;
}
