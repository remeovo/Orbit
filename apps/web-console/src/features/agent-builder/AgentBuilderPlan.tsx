import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { AgentBuilderConflict } from "./AgentBuilderConflict";
import { AgentBuilderPlanDiff } from "./AgentBuilderPlanDiff";
import { AgentBuilderPlanChanges } from "./AgentBuilderPlanChanges";
import { AgentBuilderFieldSource } from "./AgentBuilderFieldSource";
import { PromptEditor } from "../../components/PromptEditor";
import type { AgentBuilderCatalog, AgentBuilderPlan as Plan, AgentBuilderSession } from "../../api/agent-builder";
import { type BuilderMergeChoices, builderPlanDiff, agentBuilderPrompt } from "@orbit/runtime-contracts";

/** 方案字段可以手工调整，保存后作为下一轮模型的权威上下文。 */
export function AgentBuilderPlan({ plan, session, catalog, disabled, dirty, onChange, onSave, onDiscard, onApply, onOpen, onViewRequirement, conflict, onResolveConflict, onCheckConflict, onUndo }: {
  plan: Plan | null; session: AgentBuilderSession | null; catalog: AgentBuilderCatalog; disabled: boolean; dirty: boolean;
  conflict?: AgentBuilderSession | null; onResolveConflict?: (choices: BuilderMergeChoices, useLatest?: boolean) => void; onCheckConflict?: () => void; onUndo?: (id: string) => void;
  onViewRequirement?: (messageId: string) => void;
  onChange: (plan: Plan) => void; onSave: () => void; onDiscard: () => void; onApply: () => void; onOpen: () => void;
}) {
  if (!plan) return <aside className="ab-plan ab-plan-empty"><span className="ab-eyebrow">当前成果</span><h2>先聊清楚，再确定配置</h2><p>名称、职责和偏好会在这里逐步成形。你可以直接编辑，也可以继续告诉助手怎么调整。</p><div className="ab-outline"><span>名称与职责</span><span>运行模型</span><span>行为偏好与技能</span></div></aside>;
  const applied = session?.agentRevision !== undefined;
  const changed = !session?.appliedPlan || JSON.stringify(plan) !== JSON.stringify(session.appliedPlan);
  const ready = Boolean(plan.name.trim() && plan.systemPrompt.trim() && plan.modelId);
  const change = <K extends keyof Plan>(key: K, value: Plan[K]) => onChange({ ...plan, [key]: value });
  const source = (field: keyof Plan) => <AgentBuilderFieldSource onViewRequirement={onViewRequirement} source={session?.planSources?.[field]} unsaved={Boolean(session && JSON.stringify(plan[field]) !== JSON.stringify(session.plan[field]))} hasValue={Array.isArray(plan[field]) ? Boolean(plan[field].length) : Boolean(plan[field])} />;
  return <aside className="ab-plan" aria-label="Agent 设计方案">
    <div className="ab-plan-content"><header><div><span className="ab-eyebrow">当前成果</span><h2>{plan.name || "Agent 方案"}</h2></div><span className="ab-status">{!session ? "当前卡片" : dirty ? "编辑未保存" : applied ? changed ? "卡片待更新" : "已保存到卡片" : "设计中"}</span></header>
    <p className="ab-plan-note">{session ? "方案随对话保存，保存到卡片后可独立试跑。" : "这是当前已保存的配置。选择规划模型并发送需求后开始调整。"}</p>
    {conflict && session && onResolveConflict && onCheckConflict ? <AgentBuilderConflict key={`${conflict.id}-${conflict.revision}`} base={session.plan} local={plan} latest={conflict} disabled={disabled} onResolve={onResolveConflict} onRefresh={onCheckConflict} /> : null}
    {session && dirty ? <details className="ab-unsaved-diff"><summary>待保存差异 · {builderPlanDiff(session.plan, plan).length} 个字段</summary><AgentBuilderPlanDiff before={session.plan} after={plan} beforeLabel="已保存方案" afterLabel="本地草稿" /></details> : null}
    {session && onUndo ? <AgentBuilderPlanChanges session={session} disabled={disabled || dirty || Boolean(conflict)} onUndo={onUndo} /> : null}
    <fieldset disabled={disabled || !session || Boolean(conflict)}>
      <label>名称<input className="input" maxLength={36} value={plan.name} placeholder="例如：术语翻译助手" onChange={event => change("name", event.target.value)} /></label>{source("name")}
      <label>简要说明<textarea className="input" rows={3} maxLength={140} value={plan.description} placeholder="这个 Agent 解决什么问题" onChange={event => change("description", event.target.value)} /></label>{source("description")}
      <label htmlFor="builder-prompt">职责提示词<PromptEditor id="builder-prompt" value={plan.systemPrompt} maxLength={1300} placeholder="明确输入、任务边界和期望结果" onChange={value => change("systemPrompt", value)} /></label>{source("systemPrompt")}
      <label>行为偏好<textarea className="input" maxLength={240} rows={3} value={plan.preferences} placeholder="语言、语气、详细程度、术语要求…" onChange={event => change("preferences", event.target.value)} /><small>偏好会合并到实际提示词，随卡片保存并生效。</small></label>{source("preferences")}
      <label>Agent 运行模型<WorkspaceSelect className="input" disabled={disabled || !session || Boolean(conflict)} value={plan.modelId} onValueChange={value => change("modelId", value)}><option value="">请选择运行模型</option>{catalog.models.map(model => <option key={model.reference} value={model.reference}>{model.name}</option>)}</WorkspaceSelect></label>{source("modelId")}
      <div className="ab-skills"><strong>绑定技能</strong>{catalog.skills.length ? catalog.skills.map(skill => <label key={skill.id}><input type="checkbox" checked={plan.skillIds.includes(skill.id)} onChange={event => change("skillIds", event.target.checked ? [...plan.skillIds, skill.id] : plan.skillIds.filter(id => id !== skill.id))} /><span>{skill.name}<small>{skill.description}</small></span></label>) : <p>还没有已安装技能。可以先完成职责配置，之后到技能页安装。</p>}</div>{source("skillIds")}
    </fieldset>
    <details><summary>查看实际生效的提示词</summary><pre>{agentBuilderPrompt(plan) || "尚未配置"}</pre></details>
    {!ready ? <p className="ab-plan-note">还需确定名称、职责与运行模型。</p> : null}</div>
    {session ? <footer>{dirty ? <><button type="button" className="btn btn-ghost btn-sm" disabled={disabled || Boolean(conflict)} onClick={onDiscard}>撤销手动修改</button><button type="button" className="btn btn-ghost btn-sm" disabled={disabled || Boolean(conflict)} onClick={onSave}>保存方案</button></> : null}<button type="button" className="btn btn-primary btn-sm" disabled={disabled || Boolean(conflict) || !ready || (applied && !changed)} onClick={onApply}>{applied ? "保存到 Agent" : "创建 Agent 草稿"}</button>{applied ? <button type="button" className="btn btn-ghost btn-sm" disabled={disabled || Boolean(conflict) || dirty || changed} onClick={onOpen}>打开卡片与试跑</button> : null}</footer> : null}
  </aside>;
}
