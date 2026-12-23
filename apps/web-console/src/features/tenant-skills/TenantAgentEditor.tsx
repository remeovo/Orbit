import { Alert, AlertContent, AlertIcon } from "../../components/beui/components/motion/alert";
import { Checkbox } from "../../components/beui/components/motion/checkbox";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { WorkspaceInput } from "../../components/controls/WorkspaceInput";
import { Button } from "../../components/beui/components/motion/button/base";
import { useEffect, useRef, useState } from "react";
import { ORGANIZATION_AGENT_FIXED_CONTEXT_LIMIT_BYTES, ORGANIZATION_SKILL_CONTEXT_LIMIT_BYTES } from "@orbit/runtime-contracts";
import type { BrowserIdentitySession, OrganizationAgentProfile, OrganizationAgentInput, OrganizationModelConnection, OrganizationSkillVersion } from "@orbit/runtime-contracts";
import { skillApi } from "./skills-api";
import { organizationAgentApi } from "./agents-api";
import { useTenantTask } from "./use-tenant-task";
import { useSkillBindingBudget } from "./use-skill-binding-budget";

/** 只编辑无工具草稿，已绑定引用即使不在当前分页仍保留，不能被目录静默替换。 */
export function TenantAgentEditor({ value, session, onSessionInvalid, onSave, disabled, skillToBind, skillsEnabled = session.scope !== "personal" }: {
  value?: OrganizationAgentProfile; session: BrowserIdentitySession; onSessionInvalid: () => void;
  onSave: (input: OrganizationAgentInput) => void; disabled: boolean; skillsEnabled?: boolean; skillToBind?: OrganizationSkillVersion;
}) {
  const personal = session.scope === "personal";
  const { run, error } = useTenantTask(onSessionInvalid);
  const [name, setName] = useState(value?.name ?? "");
  const [instructions, setInstructions] = useState(value?.systemPrompt ?? "");
  const [modelReference, setModelReference] = useState(value?.configuration?.modelId ?? "");
  const [models, setModels] = useState<OrganizationModelConnection[]>([]);
  const [modelCursor, setModelCursor] = useState<string>();
  const [skills, setSkills] = useState<OrganizationSkillVersion[]>([]);
  const [scope, setScope] = useState<"organization" | "public">("organization");
  const [skillCursor, setSkillCursor] = useState<string>();
  const skillReads = useRef(0);
  const [loadingSkills, setLoadingSkills] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const modelReads = useRef(0);
  const [bindings, setBindings] = useState(value?.skills.map(item => item.skillId) ?? []);
  const [budgetRefresh, setBudgetRefresh] = useState(0);
  const { budget, loading: loadingBudget } = useSkillBindingBudget({ session, run, bindings, instructions, enabled: skillsEnabled && !personal, refresh: budgetRefresh });
  const budgetError = !budget ? "" : budget.skillBytes > ORGANIZATION_SKILL_CONTEXT_LIMIT_BYTES
    ? "技能上下文超过上限。请移除一项技能，或换用内容更短的版本。"
    : budget.fixedBytes > ORGANIZATION_AGENT_FIXED_CONTEXT_LIMIT_BYTES
      ? "Agent 职责和技能合计超过模型输入预算。请缩短职责，或减少绑定的技能。" : "";
  const pendingBinding = skillToBind && !bindings.includes(skillToBind.reference) ? skillToBind : undefined;
  const loadModels = (cursor = "") => {
    const generation = ++modelReads.current; setLoadingModels(true);
    void run(async signal => {
      try {
        const page = await organizationAgentApi(session, signal).models(cursor);
        if (!signal.aborted && generation === modelReads.current) { setModels(current => cursor ? [...current, ...page.connections] : page.connections); setModelCursor(page.nextCursor); }
      } finally { if (!signal.aborted && generation === modelReads.current) setLoadingModels(false); }
    });
  };
  const loadSkills = (cursor = "") => {
    const generation = ++skillReads.current; setLoadingSkills(true);
    void run(async signal => {
      try {
        const page = await skillApi(session, signal).list(scope, cursor);
        if (!signal.aborted && generation === skillReads.current) { setSkills(current => cursor ? [...current, ...page.items] : page.items); setSkillCursor(page.nextCursor); }
      } finally { if (!signal.aborted && generation === skillReads.current) setLoadingSkills(false); }
    });
  };
  useEffect(() => { if (session.permissions.includes("model.read")) loadModels(); }, []);
  useEffect(() => { setSkills([]); setSkillCursor(undefined); if (skillsEnabled) loadSkills(); return () => { skillReads.current++; }; }, [scope, skillsEnabled]);
  return <form className="tenant-card" onSubmit={event => { event.preventDefault(); if (!modelReference || pendingBinding || loadingBudget || budgetError) return; onSave({ name, instructions, modelReference, ...(skillsEnabled ? { skillReferences: bindings } : {}), ...(value ? { expectedRevision: value.revision } : {}) }); }}>
    <h2>{value ? "编辑 Agent 草稿" : "新建 Agent"}</h2>
    {error ? <p className="tenant-error" role="alert">{error}</p> : null}
    <Button variant="ghost" size="sm" type="button" disabled={disabled || loadingSkills || loadingModels} onClick={() => { loadModels(); if (skillsEnabled) { loadSkills(); setBudgetRefresh(current => current + 1); } }}>{skillsEnabled ? "刷新可选连接与技能" : "刷新模型连接"}</Button>
    <fieldset disabled={disabled || loadingSkills || loadingModels}>
      <label>Agent 名称<WorkspaceInput required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
      <label>Agent 职责<textarea aria-label="Agent 职责" required maxLength={2000} rows={4} value={instructions} onChange={event => setInstructions(event.target.value)} /></label>
      <label>模型连接<WorkspaceSelect aria-label="模型连接" value={modelReference} onValueChange={setModelReference}><option value="">选择已配置的连接</option>
        {modelReference && !models.some(item => item.reference === modelReference) ? <option value={modelReference}>当前固定引用 · {modelReference}</option> : null}
        {models.map(item => <option key={item.reference} value={item.reference}>{item.name} · 修订 {item.revision}</option>)}
      </WorkspaceSelect></label>
      {modelCursor ? <Button variant="ghost" size="sm" type="button" onClick={() => loadModels(modelCursor)}>加载更多模型连接</Button> : null}
      {!models.length ? <p className="tenant-caption">{personal ? "先在「模型连接」中添加你的模型。" : "需要管理员先配置组织模型连接。此处不接收 API Key。"}</p> : null}
      {skillsEnabled ? <><h3>草稿技能绑定 · {bindings.length}/4</h3>
      {!personal ? <section aria-label="绑定容量" className="tenant-skill-budget my-3 grid gap-2">
        {budget ? <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 rounded-xl bg-muted p-3 text-xs tabular-nums">
          <dt>技能上下文</dt><dd>{budget.skillBytes.toLocaleString("zh-CN")} / {ORGANIZATION_SKILL_CONTEXT_LIMIT_BYTES.toLocaleString("zh-CN")} 字节</dd>
          <dt>Agent 职责与技能</dt><dd>{budget.fixedBytes.toLocaleString("zh-CN")} / {ORGANIZATION_AGENT_FIXED_CONTEXT_LIMIT_BYTES.toLocaleString("zh-CN")} 字节</dd>
        </dl> : <p role="status" className="tenant-caption">{loadingBudget ? "正在计算绑定容量…" : "无法计算全部绑定的占用。可刷新连接与技能，保存时仍会检查容量。"}</p>}
        {budgetError ? <Alert variant="destructive"><AlertIcon /><AlertContent>{budgetError}</AlertContent></Alert> : null}
      </section> : null}
      {pendingBinding ? <Button variant="outline" size="sm" type="button" disabled={bindings.length >= 4}
        onClick={() => setBindings(current => [...current, pendingBinding.reference])}>加入 {pendingBinding.name} · {pendingBinding.version}</Button> : null}
      {pendingBinding && bindings.length >= 4 ? <p>草稿已有 4 个绑定。请替换其中一个版本。</p> : null}
      {bindings.map(reference => {
        const entry = reference === skillToBind?.reference ? skillToBind : skills.find(item => item.reference === reference);
        return <div key={reference} className="tenant-skill-binding">{entry ? <p>{entry.name} · {entry.version}</p> : null}<code>{reference}</code>
        <Button variant="ghost" size="sm" type="button" onClick={() => setBindings(current => current.filter(item => item !== reference))}>移除此绑定</Button>
        {pendingBinding ? <Button variant="ghost" size="sm" type="button" onClick={() => setBindings(current => current.map(item => item === reference ? pendingBinding.reference : item))}>替换为 {pendingBinding.name} · {pendingBinding.version}</Button> : null}
        </div>;
      })}
      <label>绑定技能来源<WorkspaceSelect aria-label="绑定技能来源" value={scope} onValueChange={selectedValue => setScope(selectedValue as typeof scope)}><option value="organization">组织私有</option><option value="public">平台公共</option></WorkspaceSelect></label>
      <div className="tenant-skill-options">{skills.filter(item => item.state === "active" && item.published).map(item => <label key={item.reference}><Checkbox as="span" aria-label={`${item.name} · ${item.version}`} checked={bindings.includes(item.reference)} disabled={!bindings.includes(item.reference) && bindings.length >= 4}
        onCheckedChange={checked => setBindings(current => checked ? [...current, item.reference] : current.filter(reference => reference !== item.reference))} /><span>{item.name} · {item.version}<small>{item.packageSha256}</small></span></label>)}</div>
      {!skills.some(item => item.state === "active" && item.published) ? <p>当前已加载目录没有可绑定的已发布技能。</p> : null}
      {skillCursor ? <Button variant="ghost" size="sm" type="button" onClick={() => loadSkills(skillCursor)}>加载更多可选技能</Button> : null}
      <p className="tenant-caption">保存后固定技能版本与哈希。修改草稿不会改变已有发布版本或会话。</p></> : null}
      <Button variant="primary" size="sm" className="tenant-primary" type="submit" disabled={!modelReference || Boolean(pendingBinding) || loadingBudget || Boolean(budgetError)}>保存 Agent 草稿</Button>
    </fieldset>
  </form>;
}
