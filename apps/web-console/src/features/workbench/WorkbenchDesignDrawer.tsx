import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Drawer } from "../../components/beui/components/motion/drawer";
import { Button } from "../../components/beui/components/motion/button/base";
import { UnsavedChangesDialog } from "../../components/feedback/UnsavedChangesDialog";
import { AgentBuilderPlan } from "../agent-builder/AgentBuilderPlan";
import { AgentBuilderProfile } from "../agent-builder/AgentBuilderProfile";
import { useAgentBuilder } from "../agent-builder/use-agent-builder";
import "../agent-builder/agent-builder.css";

/** 主会话只打开对应方案，不增加第二个聊天；手工编辑复用原方案并发/版本机制。 */
export function WorkbenchDesignDrawer({ designSessionId, active, busy, sequence, onClose, onDirtyChange, onSaveToAgent, onOpenAgent }: {
  designSessionId: string; active: boolean; busy: boolean; sequence: number;
  onClose: () => void; onDirtyChange: (dirty: boolean) => void;
  onSaveToAgent: () => Promise<boolean>; onOpenAgent: (id: string) => void;
}) {
  const builder = useAgentBuilder(undefined, undefined, "agent", designSessionId);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { onDirtyChange(builder.dirty); }, [builder.dirty, onDirtyChange]);
  useEffect(() => { if (!busy && !builder.dirty && !builder.conflict && !builder.loading) void builder.reload(); }, [busy, sequence]);
  const close = () => { if (builder.dirty) setConfirm(true); else onClose(); };
  return <Drawer open={active} onOpenChange={open => { if (!open) close(); }} className="orbit-detail-drawer orbit-config-drawer" ariaLabel="Agent 设计方案" labels={{ close: "关闭方案" }}>
    <header className="orbit-drawer-header"><h2>Agent 设计方案</h2><Button variant="ghost" size="icon" aria-label="关闭方案" onClick={close}><X size={18} /></Button></header>
    <div className="orbit-drawer-body ab-plan-drawer" data-drawer-no-drag>
      {confirm ? <UnsavedChangesDialog busy={builder.busy} onCancel={() => setConfirm(false)} onDiscard={() => { builder.discard(); onClose(); }} onSave={() => { void builder.savePlan().then(saved => { if (saved) onClose(); else setConfirm(false); }); }} /> : null}
      {builder.loading ? <p role="status">正在读取方案…</p> : null}
      {builder.error ? <p role="alert">{builder.error}</p> : null}
      <AgentBuilderProfile builder={builder} />
      <AgentBuilderPlan plan={builder.plan} session={builder.session} catalog={builder.catalog} disabled={busy || builder.busy || Boolean(builder.readOnly)} dirty={builder.dirty}
        conflict={builder.conflict} onResolveConflict={builder.resolveConflict} onCheckConflict={() => void builder.checkConflict()} onUndo={id => void builder.undoPlan(id)}
        onChange={builder.setPlan} onSave={() => void builder.savePlan()} onDiscard={builder.discard}
        onApply={() => { void (async () => { if (builder.dirty && !await builder.savePlan()) return; if (await onSaveToAgent()) onClose(); })(); }}
        onOpen={() => { if (builder.session) onOpenAgent(builder.session.agentId); }} />
    </div>
  </Drawer>;
}
