import { Alert, AlertContent, AlertIcon } from "../../components/beui/components/motion/alert";
import { AnimatedBadge } from "../../components/beui/components/motion/animated-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/beui/components/motion/card";
import { SkillPackageEditor } from "../skills/components/SkillPackageEditor";
import { SkillZipDownload } from "../skills/components/SkillZipDownload";
import { WorkspaceDisclosure } from "../../components/controls/WorkspaceDisclosure";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { Button } from "../../components/beui/components/motion/button/base";
import { useEffect, useRef, useState } from "react";
import { formatOrganizationSkillInstruction, ORGANIZATION_SKILL_CONTEXT_LIMIT_BYTES } from "@orbit/runtime-contracts";
import type { BrowserIdentitySession, OrganizationSkillVersion, OrganizationSkillReferences, OrganizationSkillTransition, OrganizationTextSkillPackage } from "@orbit/runtime-contracts";
import { ApiRequestError } from "../../api/client";
import { getErrorMessage, UserInputError } from "../../lib/errors/error-factory";
import { skillApi } from "./skills-api";
import { compareSkillFiles } from "./skill-preview";
import { useTenantTask } from "./use-tenant-task";

export const skillStateLabels = { active: "可用", disabled: "已停用", withdrawn: "已撤回", reclaimed: "正文已回收" };
const stateTone = { active: "success", disabled: "warning", withdrawn: "danger", reclaimed: "neutral" } as const;
const actionLabels = { disable: "停用", restore: "恢复", withdraw: "撤回", reclaim: "回收正文" };

/** 固定技能的内容、引用与状态；危险操作必须确认，冲突只刷新而不重放。 */
export function TenantSkillDetail({ value, session, onSessionInvalid, onChanged, onDiscarded, onUse, onDerive }: {
  value: OrganizationSkillVersion; session: BrowserIdentitySession;
  onSessionInvalid: () => void; onChanged: (value: OrganizationSkillVersion) => void; onUse?: (skill: OrganizationSkillVersion) => void;
  onDiscarded: (reference: string) => void;
  onDerive?: (pack: OrganizationTextSkillPackage, signal: AbortSignal) => Promise<void>;
}) {
  const { run, busy, error } = useTenantTask(onSessionInvalid);
  const [loaded, setLoaded] = useState<{ revision: number; content: OrganizationTextSkillPackage }>();
  const content = loaded?.revision === value.revision ? loaded.content : undefined;
  const [references, setReferences] = useState<OrganizationSkillReferences>();
  const [versions, setVersions] = useState<OrganizationSkillVersion[]>([]);
  const [versionCursor, setVersionCursor] = useState<string>();
  const [editor, setEditor] = useState<{ mode: "derive" | "edit"; source: { version: OrganizationSkillVersion; files: OrganizationTextSkillPackage["files"] } }>();
  const [draftStale, setDraftStale] = useState(false);
  const [comparison, setComparison] = useState<OrganizationTextSkillPackage>();
  const [compareTo, setCompareTo] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [versionConflict, setVersionConflict] = useState("");
  const reads = useRef(0), details = useRef(0);
  useEffect(() => {
    const generation = ++details.current;
    setReferences(undefined);
    void run(async signal => {
      const api = skillApi(session, signal);
      const [refs, text, family] = await Promise.all([api.references(value.reference), value.state === "reclaimed" ? undefined : api.content(value.reference), api.list(value.scope, "", { skillId: value.skillId })]);
      if (!signal.aborted && generation === details.current) {
        setReferences(refs); setLoaded(text && { revision: value.revision, content: text }); setVersions(family.items); setVersionCursor(family.nextCursor);
      }
    });
  }, [value.reference, value.revision, refresh, run]);
  const loadMoreVersions = () => void run(async signal => {
    const generation = details.current;
    const family = await skillApi(session, signal).list(value.scope, versionCursor, { skillId: value.skillId });
    if (!signal.aborted && generation === details.current) {
      setVersions(current => [...current, ...family.items.filter(item => !current.some(old => old.reference === item.reference))]);
      setVersionCursor(family.nextCursor);
    }
  }, true);
  const selectComparison = (reference: string) => {
    const generation = ++reads.current; setCompareTo(reference); setComparison(undefined);
    if (reference) void run(async signal => {
      const text = await skillApi(session, signal).content(reference);
      if (!signal.aborted && generation === reads.current) setComparison(text);
    });
  };
  const refreshDetail = async (signal: AbortSignal) => {
    try {
      const current = await skillApi(session, signal).get(value.reference);
      if (!signal.aborted) { onChanged(current); setRefresh(count => count + 1); }
    } catch (reason) {
      if (!signal.aborted && reason instanceof ApiRequestError && reason.code === "SKILL_NOT_FOUND") onDiscarded(value.reference);
      else throw reason;
    }
  };
  const changeVersion = (change: (api: ReturnType<typeof skillApi>) => Promise<OrganizationSkillVersion | { reference: string }>) => void run(async signal => {
    setVersionConflict("");
    try {
      const result = await change(skillApi(session, signal));
      if (signal.aborted) return;
      if ("state" in result) {
        if (result.state === "reclaimed") { setComparison(undefined); setCompareTo(""); }
        onChanged(result);
      } else onDiscarded(result.reference);
    } catch (reason) {
      if (!signal.aborted && reason instanceof ApiRequestError) {
        if (reason.code === "SKILL_NOT_FOUND") { onDiscarded(value.reference); return; }
        if (reason.status === 409 && reason.code !== "ORGANIZATION_CONTEXT_CHANGED") {
          await refreshDetail(signal);
          if (!signal.aborted) setVersionConflict(getErrorMessage(reason));
          return;
        }
      }
      throw reason;
    }
  }, true);
  const transition = (action: OrganizationSkillTransition) => {
    if (action === "withdraw" && !window.confirm("撤回后不可恢复；已有绑定的新推理也会被阻止。确认撤回此版本？")) return;
    if (action === "reclaim" && !window.confirm("回收会永久删除此版本正文，保留版本和哈希；同版本不能重传。确认回收？")) return;
    changeVersion(api => api.transition(value, action));
  };
  const discardDraft = () => {
    if (window.confirm(`放弃 ${value.version} 草稿？草稿正文将删除，此版本号可以重新使用。`)) changeVersion(api => api.discardDraft(value));
  };
  const saveDraft = async (pack: OrganizationTextSkillPackage, signal: AbortSignal) => {
    if (!editor) return;
    try {
      const result = await skillApi(session, signal).saveDraft(editor.source.version, pack);
      if (!signal.aborted) onChanged(result);
    } catch (reason) {
      if (!signal.aborted && reason instanceof ApiRequestError) {
        if (reason.status === 401 || reason.code === "ORGANIZATION_CONTEXT_CHANGED") onSessionInvalid();
        if (["SKILL_REVISION_CONFLICT", "SKILL_STATE_CONFLICT", "SKILL_NOT_FOUND"].includes(reason.code ?? "")) {
          setDraftStale(true);
          throw new UserInputError("草稿已变化。当前输入仍保留，请复制要留用的内容，再关闭表单并查看最新版本。");
        }
      }
      throw reason;
    }
  };
  const download = () => void run(async signal => {
    const pack = await skillApi(session, signal).content(value.reference);
    if (signal.aborted) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(pack)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${value.skillId}-${value.version}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }, true);
  const canUse = onUse && value.published && value.state === "active" && ["skill.use", "agent.read", "agent.edit", "model.read"].every(permission => session.permissions.includes(permission));
  const canPublish = value.scope === "organization" && session.permissions.includes("skill.publish");
  const canEditDraft = onDerive && !value.published && value.state === "active";
  const candidates = versions.filter(item => item.reference !== value.reference && item.skillId === value.skillId && item.scope === value.scope && item.state !== "reclaimed");
  const contextBytes = content && value.state !== "reclaimed" ? new TextEncoder().encode(formatOrganizationSkillInstruction(value, content)).byteLength : undefined;
  const differences = content && comparison ? compareSkillFiles(comparison, content) : [];
  return <Card size="compact" role="region" aria-label="技能详情">
    <CardHeader>
      <CardDescription>{value.scope === "public" ? "平台公共技能 · 组织内只读" : "组织私有技能"}</CardDescription>
      <CardTitle as="h2" className="break-words text-xl">{value.name} <small className="font-mono text-sm text-muted-foreground">{value.version}</small></CardTitle>
      <div className="flex flex-wrap items-center gap-2">
        <AnimatedBadge size="sm" status={value.state === "active" && !value.published ? "neutral" : stateTone[value.state]}>{`${skillStateLabels[value.state]} · ${value.published ? "已发布" : "未发布"}`}</AnimatedBadge>
        <span className="text-xs text-muted-foreground">修订 {value.revision}</span>
      </div>
    </CardHeader>
    <CardContent className="grid gap-5">
      <dl className="grid gap-x-5 gap-y-1 rounded-xl bg-muted px-4 py-3 text-xs sm:grid-cols-[auto_minmax(0,1fr)]">
        <dt className="text-muted-foreground">固定引用</dt><dd className="break-all font-mono">{value.reference}</dd>
        <dt className="text-muted-foreground">SHA-256</dt><dd className="break-all font-mono">{value.packageSha256}</dd>
        <dt className="text-muted-foreground">正文大小</dt><dd>{value.bytes.toLocaleString()} 字节</dd>
        {contextBytes !== undefined ? <><dt className="text-muted-foreground">模型上下文占用</dt><dd>{contextBytes.toLocaleString("zh-CN")} / {ORGANIZATION_SKILL_CONTEXT_LIMIT_BYTES.toLocaleString("zh-CN")} 字节</dd></> : null}
      </dl>
      {contextBytes !== undefined && contextBytes > ORGANIZATION_SKILL_CONTEXT_LIMIT_BYTES ? <Alert variant="warning"><AlertIcon /><AlertContent>此版本单独绑定也会超过技能上下文上限。请精简正文或参考文本后再用于 Agent。</AlertContent></Alert> : null}
      {error || versionConflict ? <Alert variant="destructive"><AlertIcon /><AlertContent>{error || versionConflict}</AlertContent></Alert> : null}
      {!editor ? <div className="flex flex-wrap items-center gap-2">
        {canPublish && !value.published && value.state === "active" ? <Button size="sm" disabled={busy || !content} onClick={() => changeVersion(api => api.publish(value))}>发布此版本</Button> : null}
        {canUse ? <Button size="sm" disabled={busy} onClick={() => onUse(value)}>用于 Agent</Button> : null}
        {canEditDraft ? <>
          <Button variant="outline" size="sm" disabled={busy || !content} onClick={() => content && setEditor({ mode: "edit", source: { version: value, files: content.files } })}>编辑草稿</Button>
          <Button variant="ghost" size="sm" disabled={busy || !references || !!(references.totalProfiles || references.totalVersions)} onClick={discardDraft}>放弃草稿</Button>
        </> : null}
        {onDerive && content && value.state !== "reclaimed" ? <Button variant="outline" size="sm" disabled={busy} onClick={() => setEditor({ mode: "derive", source: { version: value, files: content.files } })}>派生新版本</Button> : null}
        {canPublish ? ([...(value.state === "active" ? ["disable", "withdraw"] : value.state === "disabled" ? ["restore", "withdraw", "reclaim"] : value.state === "withdrawn" ? ["reclaim"] : [])] as OrganizationSkillTransition[]).map(action =>
          <Button variant="ghost" size="sm" key={action} disabled={busy || action === "reclaim" && (!references || !!references.totalProfiles || !!references.totalVersions)} onClick={() => transition(action)}>{actionLabels[action]}</Button>) : null}
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setVersionConflict(""); void run(refreshDetail, true); }}>刷新技能详情</Button>
      </div> : null}
      {canPublish && !editor ? <p className="text-xs text-muted-foreground">停用可以恢复，撤回不可恢复。状态变更阻止新使用；历史仍可读取，在途请求允许完成。</p> : null}
      {editor && onDerive ? <SkillPackageEditor mode={editor.mode} organization source={editor.source}
        submitLabel={editor.mode === "edit" ? "保存草稿修改" : "保存新版本草稿"} submitDisabled={editor.mode === "edit" && (draftStale || value.revision !== editor.source.version.revision)}
        onSave={editor.mode === "edit" ? saveDraft : onDerive} onClose={() => {
          setEditor(undefined);
          if (draftStale) { setDraftStale(false); void run(refreshDetail, true); }
        }} /> : null}
      <section className="grid gap-2 border-t border-border pt-4">
        <h3 className="font-semibold">引用关系</h3>
        {references ? <><p className="text-muted-foreground">Agent 草稿 {references.totalProfiles} 个 · 历史发布版本 {references.totalVersions} 个</p>
          {!!(references.totalProfiles || references.totalVersions) && <WorkspaceDisclosure label="查看引用（各最多 100 条）">
            {references.profiles.map(item => <p key={item.id}>草稿 {item.id} · 修订 {item.revision}</p>)}
            {references.versions.map(item => <p key={item.id}>Agent {item.agentProfileId} · 发布 v{item.version}</p>)}
          </WorkspaceDisclosure>}</> : <p role="status">正在读取引用…</p>}
      </section>
      <section className="grid gap-2 border-t border-border pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">文本预览</h3>
          {value.state !== "reclaimed" ? <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={download}>下载技能包 JSON</Button>
            <SkillZipDownload id={value.skillId} version={value.version} disabled={busy} load={async signal => {
              try { return (await skillApi(session, signal).content(value.reference)).files; }
              catch (reason) {
                if (!signal.aborted && reason instanceof ApiRequestError && (reason.status === 401 || reason.code === "ORGANIZATION_CONTEXT_CHANGED")) onSessionInvalid();
                throw reason;
              }
            }} />
          </div> : null}
        </div>
        {value.state === "reclaimed" ? <p>正文已回收，版本身份与哈希保留。</p> : content ? content.files.map(file => <WorkspaceDisclosure label={file.path} key={file.path} defaultOpen={file.path === "SKILL.md"}>
          <pre className="rounded-xl bg-muted p-3 text-xs leading-relaxed">{file.content}</pre>
        </WorkspaceDisclosure>) : <p role="status">正在读取正文…</p>}
      </section>
      {content && (candidates.length || versionCursor) ? <section className="grid gap-3 border-t border-border pt-4">
        <h3 className="font-semibold">版本对比</h3>
        <label className="grid max-w-xs gap-1.5 text-xs font-medium text-muted-foreground">对比基准<WorkspaceSelect aria-label="对比基准" value={compareTo} onValueChange={selectComparison}>
          <option value="">选择同一技能的版本</option>{candidates.map(item => <option key={item.reference} value={item.reference}>{item.version} · {skillStateLabels[item.state]}</option>)}
        </WorkspaceSelect></label>
        {compareTo ? <p className="text-xs text-muted-foreground">从基准版本 → 当前 {value.version}。</p> : null}
        {versionCursor ? <Button variant="ghost" size="sm" className="justify-self-start" disabled={busy} onClick={loadMoreVersions}>加载更多同技能版本</Button> : null}
        {content && comparison && !differences.length ? <p>两个版本的文本一致。</p> : null}
        {differences.map(file => <WorkspaceDisclosure label={`${file.kind} · ${file.path}`} key={file.path} defaultOpen>
          <div className="grid gap-3 sm:grid-cols-2">{[["基准", file.before], ["当前", file.after]].map(([label, text]) => <div key={label} className="min-w-0">
            <h4 className="mb-1 text-xs font-medium text-muted-foreground">{label}</h4><pre className="rounded-xl bg-muted p-3 text-xs leading-relaxed">{text ?? "（不存在）"}</pre>
          </div>)}</div>
        </WorkspaceDisclosure>)}
      </section> : null}
    </CardContent>
  </Card>;
}
