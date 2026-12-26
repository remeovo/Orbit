import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { parseBuilderWorkflowDesign, type AgentBuilderSession } from "@orbit/runtime-contracts";
import { agentBuilderApi as api } from "../../api/agent-builder";
import { getErrorMessage } from "../../lib/errors/error-factory";
import type { WorkflowDraft } from "@orbit/workflow-core";
import { WorkflowQuickFields } from "../workflow/editor/WorkflowQuickFields";
/** 角色来源、独立验证和流程步骤随对话展示，产品写入由明确按钮触发。 */
export function AgentBuilderWorkflowPlan({ session, busy, onReload, onOpen, onBusy, onDirtyChange, actionsRef, managed, onMaterialize, onConfigureRole }: { managed?: boolean; onMaterialize?: () => Promise<boolean>; onConfigureRole?: (roleId: string) => Promise<boolean>; session: AgentBuilderSession | null; busy: boolean; onDirtyChange?: (dirty: boolean) => void; actionsRef?: MutableRefObject<{ save: () => Promise<boolean>; discard: () => void } | null>; onBusy?: (busy: boolean) => void; onReload: () => Promise<void>; onOpen?: (id: string) => Promise<void> }) {
  const [status, setStatus] = useState<Awaited<ReturnType<typeof api.workflowStatus>>>();
  const [error, setError] = useState(""); const [working, setWorking] = useState(false);
  const [json, setJson] = useState("");
  const [quickDraft, setQuickDraft] = useState<WorkflowDraft>();
  const [editing, setEditing] = useState(false);
  const statusRequest = useRef(0);
  const design = session?.workflowDesign;
  const dirty = Boolean(design && (quickDraft ? quickDraft !== design.draft : editing && json !== JSON.stringify(design, null, 2)));
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  async function save() {
    if (!session || !design || busy || working) return false;
    let candidate;
    if (quickDraft && (!quickDraft.name.trim() || quickDraft.nodes.some((node, index) => node.label !== design.draft.nodes[index]?.label && !node.label.trim()))) { setError("流程名称和节点名称不能为空。"); return false; }
    try { candidate = parseBuilderWorkflowDesign(quickDraft ? { ...design, draft: quickDraft } : JSON.parse(json)); }
    catch { setError("设计 JSON 无效，请检查语法和配置字段；原输入已保留。"); return false; }
    setWorking(true); setError("");
    try { await api.workflowUpdate(session, candidate); await onReload(); return true; }
    catch (cause) { setError(getErrorMessage(cause)); return false; }
    finally { setWorking(false); }
  }
  const discard = () => { setQuickDraft(undefined); setJson(JSON.stringify(design, null, 2)); setEditing(false); setError(""); };
  if (actionsRef) actionsRef.current = { save, discard };
  useEffect(() => { onBusy?.(working); return () => onBusy?.(false); }, [working, onBusy]);
  async function refresh() {
    if (!session || !design) return;
    const request = ++statusRequest.current;
    try { const result = await api.workflowStatus(session.id); if (request === statusRequest.current) { setStatus(result); setError(""); } }
    catch (cause) { if (request === statusRequest.current) setError(getErrorMessage(cause)); }
  }
  useEffect(() => { setStatus(undefined); setJson(""); setEditing(false); setQuickDraft(undefined); void refresh(); return () => { statusRequest.current++; }; }, [session?.id, session?.revision]);
  async function action(path: string) {
    if (!session || busy || working || dirty) return; setWorking(true); setError("");
    try { await api.workflowAction(session, path); await onReload(); }
    catch (cause) { setError(getErrorMessage(cause)); } finally { setWorking(false); }
  }
  if (!design) return <aside className="ab-plan ab-plan-empty"><h2>先确定流程，再补齐角色</h2><p>一起确认输入、角色分工、步骤和产物。已有 Agent 优先复用，新角色独立验证后再接入。</p></aside>;
  return <aside className="ab-plan ab-workflow-plan"><div className="ab-plan-content"><h2>{design.draft.name}</h2><p>{design.draft.summary}</p>
    {error ? <p role="alert" className="ab-error">{error}</p> : null}
    {design.openQuestions.length ? <section><h3>待确认问题</h3><ul>{design.openQuestions.map((question, i) => <li key={i}>{question}</li>)}</ul><p>在对话中逐项确认后，助手会更新方案。</p></section> : null}
    <h3>角色与独立验证</h3>{design.roles.map(role => { const current = status?.roles.find(item => item.roleId === role.id); return <section className="ab-workflow-role" key={role.id}><strong>{role.plan?.name ?? role.id}</strong><p>{role.purpose}</p><small>{role.agentVersionId ? `复用固定版本 ${role.agentVersionId}` : `${role.plan?.modelId} · ${role.plan?.skillIds.length ?? 0} 项技能`}</small>{role.plan ? <details><summary>角色配置与测试输入</summary><p>{role.plan.systemPrompt}</p><p>{role.plan.preferences}</p><pre>{JSON.stringify(role.testInputs, null, 2)}</pre></details> : null}<p>状态：{({ missing: "待创建", configuration_changed: "配置已变化，需重新验证", draft: "待独立试跑", succeeded: "试跑通过", failed: "试跑失败", running: "试跑中", queued: "排队中", cancelled: "已取消", reused: "复用已有版本" } as Record<string, string>)[current?.status ?? ""] ?? "待刷新"}</p>{current?.error ? <p>{current.error}</p> : null}{current?.output ? <details><summary>查看真实试跑输出</summary><pre>{JSON.stringify(current.output, null, 2)}</pre></details> : null}{role.plan && !managed ? <div className="ab-workflow-actions"><button type="button" disabled={busy || working || dirty || current?.status !== "missing"} onClick={() => void action(`roles/${role.id}/prepare`)}>创建角色草稿</button><button type="button" disabled={busy || working || dirty || !["draft", "failed", "succeeded", "cancelled"].includes(current?.status ?? "")} onClick={() => void action(`roles/${role.id}/test`)}>独立试跑</button>{current?.runId ? <small>运行 {current.runId}</small> : null}</div> : null}</section>; })}
    {managed && onConfigureRole ? design.roles.filter(role => role.plan).map(role => <button type="button" key={role.id} disabled={busy || working || dirty} onClick={() => void onConfigureRole(role.id)}>通过主助手配置 {role.plan!.name}</button>) : null}
    <button type="button" disabled={working} onClick={() => void refresh()}>刷新验证结果</button>
    <h3>处理步骤</h3>
    <ol>{design.draft.nodes.filter(node => !["start", "end"].includes(node.type)).map(node => {
      const outgoing = design.draft.edges.filter(edge => edge.source.nodeId === node.id);
      return <li key={node.id}>
        <strong>{node.label}</strong> · {node.type}
        {outgoing.length ? <ul className="pl-3 text-xs text-muted-foreground [overflow-wrap:anywhere]" aria-label={`${node.label}的后续节点`}>
          {outgoing.map(({ id, source, target }) => {
            const port = node.ports.outputs.find(port => port.id === source.portId);
            const label = design.draft.nodes.find(node => node.id === target.nodeId)?.label ?? target.nodeId;
            return <li key={id}>{node.ports.outputs.length > 1 ? `${port?.name ?? source.portId} ` : ""}→ {label}</li>;
          })}
        </ul> : null}
      </li>;
    })}</ol>
    {managed ? <section><h3>微调方案</h3><WorkflowQuickFields draft={quickDraft ?? design.draft} disabled={busy || working || editing && dirty} onChange={draft => { setEditing(false); setQuickDraft(draft); }} />
      {quickDraft ? <div className="ab-workflow-actions"><button type="button" disabled={busy || working} onClick={() => void save()}>保存方案修改</button><button type="button" disabled={busy || working} onClick={discard}>放弃修改</button></div> : null}</section> : null}
    <details onToggle={event => { if (event.currentTarget.open && !editing && !quickDraft) { setJson(JSON.stringify(design, null, 2)); setEditing(true); } }}><summary>高级细调设计 JSON</summary><textarea aria-label="Workflow 设计 JSON" rows={12} value={quickDraft ? JSON.stringify({ ...design, draft: quickDraft }, null, 2) : json} disabled={busy || working || Boolean(quickDraft)} onChange={event => { setEditing(true); setJson(event.target.value); }} /><div className="ab-workflow-actions"><button type="button" disabled={busy || working || Boolean(quickDraft)} onClick={() => { try { setJson(JSON.stringify(JSON.parse(json), null, 2)); setError(""); } catch { setError("JSON 语法无效，请检查后保存。"); } }}>格式化</button><button type="button" disabled={busy || working || Boolean(quickDraft)} onClick={() => void save()}>保存细调</button><button type="button" disabled={busy || working || !dirty || Boolean(quickDraft)} onClick={() => setJson(JSON.stringify(design, null, 2))}>放弃细调</button></div></details>
    <p>试跑通过只说明执行成功，请检查实际回答是否符合职责。生成后可在画布继续精调并综合试跑。</p>
  </div><footer className="ab-plan-footer"><button type="button" disabled={busy || working || dirty || design.openQuestions.length > 0 || !design.roles.every(role => ["reused", "succeeded"].includes(status?.roles.find(item => item.roleId === role.id)?.status ?? ""))} onClick={() => { if (managed) void onMaterialize?.(); else void action("materialize"); }}>生成可编辑 Workflow 草稿</button>{session?.workflowDraftId && onOpen ? <button type="button" disabled={busy || working || dirty} onClick={() => { void onOpen(session.workflowDraftId!).catch(cause => setError(getErrorMessage(cause))); }}>{managed ? "在侧栏编辑草稿" : "打开 Workflow 画布"}</button> : null}</footer></aside>;
}
