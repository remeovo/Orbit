import { Drawer } from "../../components/beui/components/motion/drawer";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { Button } from "../../components/beui/components/motion/button/base";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bot, Expand, History, Minimize2, PanelRight, Plus, X } from "lucide-react";
import { AgentBuilderChat } from "./AgentBuilderChat";
import { UnsavedChangesDialog } from "../../components/feedback/UnsavedChangesDialog";
import { AgentBuilderPlan } from "./AgentBuilderPlan";
import { useAgentBuilder } from "./use-agent-builder";
import "./agent-builder.css";
import { getErrorMessage } from "../../lib/errors/error-factory";

/** 多轮搭建独立窗口；对话与方案并排，窄屏按任务切换。 */
export function AgentBuilderDialog({ agentId, onClose, onApplied, onOpenAgent, onManual, sidebarTrigger, active = true, chatRequest, onConsumeChatRequest, inline = false }: {
  inline?: boolean;
  sidebarTrigger?: ReactNode;
  active?: boolean;
  onManual?: () => void;
  chatRequest?: string;
  onConsumeChatRequest?: () => void;
  agentId?: string; onClose: () => void; onApplied: () => void | Promise<void>; onOpenAgent: (id: string) => Promise<void>;
}) {
  const builder = useAgentBuilder(agentId, onApplied);
  const { setInput } = builder;
  useEffect(() => {
    if (chatRequest === undefined) return;
    if (chatRequest) setInput(chatRequest);
    onConsumeChatRequest?.();
  }, [chatRequest, onConsumeChatRequest, setInput]);
  const [showContext, setShowContext] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [showPlan, setShowPlan] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [openError, setOpenError] = useState("");
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => { const previous = document.activeElement as HTMLElement | null;if (!inline) dialog.current?.focus();return () => { if (!inline) previous?.focus(); }; }, [inline]);
  const plan = (<AgentBuilderPlan plan={builder.plan ?? builder.baseline} session={builder.session} catalog={builder.catalog} disabled={builder.busy} dirty={builder.dirty} onChange={builder.setPlan} onSave={() => void builder.savePlan()} onDiscard={builder.discard} onApply={() => void builder.apply()} onOpen={() => { if (builder.session) { setOpenError("");void onOpenAgent(builder.session.agentId).then(() => setShowPlan(false)).catch(cause => setOpenError(getErrorMessage(cause))); } }} />);
  const close = () => { if (builder.dirty) { setConfirmClose(true);return; }builder.stop();onClose(); };
  return <div className={inline ? "ab-inline" : "ab-backdrop"}><div ref={dialog} role={inline ? "region" : "dialog"} aria-modal={inline ? undefined : true} aria-labelledby="ab-title" tabIndex={-1} className={`ab-dialog ${expanded ? "ab-expanded" : ""} ${showContext ? "ab-show-context" : ""}`} onKeyDown={event => {
    if (!inline && !event.defaultPrevented && event.key === "Escape") { event.stopPropagation();close(); }
    if (event.key === "Tab" && !inline) {
      if ((event.target as HTMLElement).closest("dialog")) return;
      const controls = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), summary') ?? []).filter(element => element.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault();last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault();first?.focus(); }
    }
  }}>
    {confirmClose ? <UnsavedChangesDialog busy={builder.busy} onCancel={() => setConfirmClose(false)} onDiscard={() => { builder.stop();onClose(); }} onSave={() => { void builder.savePlan().then(saved => { if (saved) onClose();else setConfirmClose(false); }); }} /> : null}
    <header className="ab-header"><div className="ab-heading">{sidebarTrigger}<Bot aria-hidden="true" /><div><h1 id="ab-title">AI 搭建助手</h1></div></div><div className="ab-header-actions"><Button variant="ghost" size="sm" type="button" className="btn btn-ghost btn-sm ab-context-toggle" aria-controls="ab-context" aria-expanded={showContext} onClick={() => setShowContext(value => !value)}><History size={14} />历史会话</Button><Button variant="ghost" size="sm" aria-expanded={showPlan} aria-haspopup={inline ? "dialog" : undefined} aria-controls={showPlan || !inline ? "ab-panel-plan" : undefined} onClick={() => setShowPlan(value => !value)}><PanelRight size={16} aria-hidden="true" />{showPlan ? "返回对话" : "Agent 方案"}</Button>{onManual ? <Button variant="ghost" size="sm" onClick={onManual}>手动填写</Button> : null}{!inline ? <Button variant="ghost" size="icon" type="button" className="tool-btn" aria-label={expanded ? "还原窗口" : "放大窗口"} onClick={() => setExpanded(value => !value)}>{expanded ? <Minimize2 /> : <Expand />}</Button> : null}<Button variant="ghost" size="icon" type="button" className="tool-btn" aria-label="关闭搭建助手" title="关闭后可从历史会话继续" onClick={close}><X /></Button></div></header>
    <div className="ab-context" id="ab-context" hidden={!showContext}><label>搭建会话<WorkspaceSelect className="input" aria-label="搭建会话" disabled={builder.busy || builder.loading} value={builder.session?.id ?? ""} onValueChange={selectedValue => { if (selectedValue) void builder.select(selectedValue); }}><option value="">{agentId ? "调整当前 Agent" : "选择历史或开始新设计"}</option>{builder.sessions.map(session => <option key={session.id} value={session.id}>{session.title}</option>)}</WorkspaceSelect></label><Button variant="ghost" size="sm" type="button" className="btn btn-ghost btn-sm" disabled={builder.busy || builder.dirty} onClick={builder.reset}><Plus size={14} />新设计</Button></div>
    {builder.loading ? <p className="ab-notice" role="status">正在读取模型、技能与搭建历史…</p> : null}
    {openError ? <p className="ab-error" role="alert">{openError}</p> : null}
    {builder.error ? <div className="ab-error" role="alert">{builder.error}<Button variant="ghost" size="sm" type="button" disabled={builder.busy || builder.dirty} onClick={() => void builder.reload()}>重新加载</Button></div> : null}
    {!builder.loading && !builder.error && !builder.catalog.models.length ? <p className="ab-notice">添加模型后即可开始搭建。 <a href="#settings/models">打开模型配置</a></p> : null}
    <div className={`ab-body ${showPlan && !inline ? "ab-with-plan" : ""}`}>
      <AgentBuilderChat builder={builder} agentId={agentId} />
      {!inline ? <div className="ab-plan-panel" id="ab-panel-plan" role="region" aria-label="Agent 方案" hidden={!showPlan}>{plan}</div> : null}
    </div>
    {inline ? <Drawer open={showPlan && active} onOpenChange={setShowPlan} className="orbit-detail-drawer orbit-config-drawer" ariaLabel="Agent 方案" labels={{ close: "关闭 Agent 方案" }}>
      <header className="orbit-drawer-header" id="ab-panel-plan"><h2>Agent 方案</h2><Button variant="ghost" size="icon" aria-label="关闭方案" onClick={() => setShowPlan(false)}><X size={18} /></Button></header>
      <div className="orbit-drawer-body ab-plan-drawer" data-drawer-no-drag>{plan}</div>
    </Drawer> : null}
  </div></div>;
}
