import { useReducedMotionConfig } from "motion/react";
import { Drawer } from "../../components/beui/components/motion/drawer";
import { AgentBuilderHistory } from "./AgentBuilderHistory";
import { AgentBuilderProfile } from "./AgentBuilderProfile";
import { AgentBuilderTurnStatus } from "./AgentBuilderTurnStatus";
import { AgentBuilderWorkflowPlan } from "./AgentBuilderWorkflowPlan";
import { Button } from "../../components/beui/components/motion/button/base";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Bot, Expand, History, Minimize2, PanelRight, Plus, X } from "lucide-react";
import { AgentBuilderChat } from "./AgentBuilderChat";
import { UnsavedChangesDialog } from "../../components/feedback/UnsavedChangesDialog";
import { AgentBuilderPlan } from "./AgentBuilderPlan";
import { useAgentBuilder } from "./use-agent-builder";
import "./agent-builder.css";
import { getErrorMessage } from "../../lib/errors/error-factory";

/** 多轮搭建独立窗口；对话与方案并排，窄屏按任务切换。 */
export function AgentBuilderDialog({ agentId, onClose, onApplied, onOpenAgent, onManual, sidebarTrigger, active = true, chatRequest, onConsumeChatRequest, inline = false, mode = "agent", onOpenWorkflow }: {
  mode?: "agent" | "workflow"; onOpenWorkflow?: (id: string) => Promise<void>;
  inline?: boolean;
  sidebarTrigger?: ReactNode;
  active?: boolean;
  onManual?: () => void;
  chatRequest?: string;
  onConsumeChatRequest?: () => void;
  agentId?: string; onClose: () => void; onApplied: () => void | Promise<void>; onOpenAgent: (id: string) => Promise<void>;
}) {
  const reduceMotion = useReducedMotionConfig();
  const titleId = useId();
  const builder = useAgentBuilder(agentId, onApplied, mode);
  const { setInput } = builder;
  useEffect(() => {
    if (chatRequest === undefined) return;
    if (chatRequest) setInput(chatRequest);
    onConsumeChatRequest?.();
  }, [chatRequest, onConsumeChatRequest, setInput]);
  const [workflowDirty, setWorkflowDirty] = useState(false);
  const [productWorking, setProductWorking] = useState(false);
  const workflowEditorActions = useRef<{ save: () => Promise<boolean>; discard: () => void } | null>(null);
  const [showContext, setShowContext] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [showPlan, setShowPlan] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [openError, setOpenError] = useState("");
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => { const previous = document.activeElement as HTMLElement | null;if (!inline) dialog.current?.focus();return () => { if (!inline) previous?.focus(); }; }, [inline]);
  const plan = mode === "workflow" ? <AgentBuilderWorkflowPlan session={builder.session} busy={Boolean(builder.busy || builder.readOnly)} onReload={builder.reload} onOpen={onOpenWorkflow} onDirtyChange={setWorkflowDirty} onBusy={setProductWorking} actionsRef={workflowEditorActions} /> : (<AgentBuilderPlan plan={builder.plan ?? builder.baseline} session={builder.session} catalog={builder.catalog} disabled={Boolean(builder.busy || builder.readOnly)} dirty={builder.dirty} conflict={builder.conflict} onResolveConflict={builder.resolveConflict} onCheckConflict={() => void builder.checkConflict()} onUndo={id => void builder.undoPlan(id)} onViewRequirement={messageId => { setShowPlan(false); requestAnimationFrame(() => document.getElementById(`ab-message-${messageId}`)?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" })); }} onChange={builder.setPlan} onSave={() => void builder.savePlan()} onDiscard={builder.discard} onApply={() => void builder.apply()} onOpen={() => { if (builder.session) { setOpenError("");void onOpenAgent(builder.session.agentId).then(() => setShowPlan(false)).catch(cause => setOpenError(getErrorMessage(cause))); } }} />);
  const close = () => { if (productWorking) return; if (builder.dirty || workflowDirty) { setConfirmClose(true);return; }builder.stop();onClose(); };
  return <div className={inline ? "ab-inline" : "ab-backdrop"}><div ref={dialog} role={inline ? "region" : "dialog"} aria-modal={inline ? undefined : true} aria-labelledby={titleId} tabIndex={-1} className={`ab-dialog ${expanded ? "ab-expanded" : ""} ${showContext ? "ab-show-context" : ""}`} onKeyDown={event => {
    if (!inline && !event.defaultPrevented && event.key === "Escape") { event.stopPropagation();close(); }
    if (event.key === "Tab" && !inline) {
      if ((event.target as HTMLElement).closest("dialog")) return;
      const controls = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), summary') ?? []).filter(element => element.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault();last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault();first?.focus(); }
    }
  }}>
    {confirmClose ? <UnsavedChangesDialog busy={builder.busy || productWorking} onCancel={() => setConfirmClose(false)} onDiscard={() => { workflowEditorActions.current?.discard(); builder.stop();onClose(); }} onSave={() => { void (mode === "workflow" ? workflowEditorActions.current?.save() ?? Promise.resolve(false) : builder.savePlan()).then(saved => { if (saved) onClose();else setConfirmClose(false); }); }} /> : null}
    <header className="ab-header"><div className="ab-heading">{sidebarTrigger}<Bot aria-hidden="true" /><div><h1 id={titleId}>{mode === "workflow" ? "AI Workflow 搭建助手" : "AI 搭建助手"}</h1></div></div><div className="ab-header-actions"><Button variant="ghost" size="sm" type="button" className="btn btn-ghost btn-sm ab-context-toggle" aria-controls="ab-context" aria-expanded={showContext} onClick={() => setShowContext(value => !value)}><History size={14} />历史会话</Button><Button variant="ghost" size="sm" aria-expanded={showPlan} aria-haspopup={inline ? "dialog" : undefined} aria-controls={showPlan || !inline ? "ab-panel-plan" : undefined} onClick={() => setShowPlan(value => !value)}><PanelRight size={16} aria-hidden="true" />{showPlan ? "返回对话" : mode === "workflow" ? "Workflow 方案" : "Agent 方案"}</Button>{onManual && mode === "agent" ? <Button variant="ghost" size="sm" onClick={onManual}>手动填写</Button> : null}{!inline ? <Button variant="ghost" size="icon" type="button" className="tool-btn" aria-label={expanded ? "还原窗口" : "放大窗口"} onClick={() => setExpanded(value => !value)}>{expanded ? <Minimize2 /> : <Expand />}</Button> : null}<Button variant="ghost" size="icon" type="button" className="tool-btn" aria-label="关闭搭建助手" disabled={productWorking} title="关闭后可从历史会话继续" onClick={close}><X /></Button></div></header>
    <div className="ab-context" id="ab-context" hidden={!showContext}>{showContext ? <AgentBuilderHistory mode={mode} busy={Boolean(builder.busy || productWorking)} dirty={builder.dirty || workflowDirty} currentId={builder.session?.id} onSelect={builder.select} onChanged={id => { builder.forget(id); void builder.reload(); }} /> : null}<Button variant="ghost" size="sm" disabled={builder.busy || productWorking || builder.dirty || workflowDirty} onClick={builder.reset}><Plus size={14} />新设计</Button></div>
    {builder.readOnly ? <p className="ab-notice">已归档的设计仅供查看，请在历史会话中恢复后继续。</p> : null}
    {builder.loading ? <p className="ab-notice" role="status">正在读取模型、技能与搭建历史…</p> : null}
    {openError ? <p className="ab-error" role="alert">{openError}</p> : null}
    {builder.error ? <div className="ab-error" role="alert">{builder.error}<Button variant="ghost" size="sm" type="button" disabled={builder.busy || builder.dirty || workflowDirty} onClick={() => void builder.reload()}>重新加载</Button></div> : null}
    {!builder.loading && !builder.error && !builder.catalog.models.length ? <p className="ab-notice">添加模型后即可开始搭建。 <a href="#settings/models">打开模型配置</a></p> : null}
    {builder.conflict ? <p className="ab-notice" role="status">本地方案仍保留。<Button variant="ghost" size="sm" onClick={() => setShowPlan(true)}>查看方案冲突</Button></p> : null}
    <AgentBuilderProfile builder={{ ...builder, dirty: builder.dirty || workflowDirty }} />
    <AgentBuilderTurnStatus mode={mode} currentRevision={builder.session?.revision} turn={builder.turn} recovering={builder.recovering} onRefresh={() => { if (!workflowDirty) void builder.reload(); }} />
    <div className={`ab-body ${showPlan && !inline ? "ab-with-plan" : ""}`}>
      <AgentBuilderChat builder={{ ...builder, dirty: builder.dirty || workflowDirty, busy: builder.busy || productWorking }} agentId={agentId} />
      {!inline ? <div className="ab-plan-panel" id="ab-panel-plan" role="region" aria-label={mode === "workflow" ? "Workflow 方案" : "Agent 方案"} hidden={!showPlan}>{plan}</div> : null}
    </div>
    {inline ? <Drawer open={showPlan && active} onOpenChange={setShowPlan} className="orbit-detail-drawer orbit-config-drawer" ariaLabel={mode === "workflow" ? "Workflow 方案" : "Agent 方案"} labels={{ close: "关闭 Agent 方案" }}>
      <header className="orbit-drawer-header" id="ab-panel-plan"><h2>{mode === "workflow" ? "Workflow 方案" : "Agent 方案"}</h2><Button variant="ghost" size="icon" aria-label="关闭方案" onClick={() => setShowPlan(false)}><X size={18} /></Button></header>
      <div className="orbit-drawer-body ab-plan-drawer" data-drawer-no-drag>{plan}</div>
    </Drawer> : null}
  </div></div>;
}
