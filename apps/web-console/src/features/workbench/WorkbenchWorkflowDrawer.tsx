import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Drawer } from "../../components/beui/components/motion/drawer";
import { Button } from "../../components/beui/components/motion/button/base";
import { UnsavedChangesDialog } from "../../components/feedback/UnsavedChangesDialog";
import { AgentBuilderWorkflowPlan } from "../agent-builder/AgentBuilderWorkflowPlan";
import { AgentBuilderProfile } from "../agent-builder/AgentBuilderProfile";
import { useAgentBuilder } from "../agent-builder/use-agent-builder";
import "../agent-builder/agent-builder.css";

/** 主对话的流程方案抽屉，复用原细调组件；角色与草稿写入继续通过主任务协调。 */
export function WorkbenchWorkflowDrawer({ designSessionId, active, busy, sequence, onClose, onDirtyChange, onSave, onConfigureRole, onOpen }: {
  designSessionId: string; active: boolean; busy: boolean; sequence: number; onClose: () => void; onDirtyChange: (dirty: boolean) => void;
  onSave: () => Promise<boolean>; onConfigureRole: (roleId: string) => Promise<boolean>; onOpen: (id: string) => void;
}) {
  const builder = useAgentBuilder(undefined, undefined, "workflow", designSessionId);
  const [dirty, setDirty] = useState(false), [working, setWorking] = useState(false), [confirm, setConfirm] = useState(false);
  const actions = useRef<{ save: () => Promise<boolean>; discard: () => void } | null>(null);
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false); }, [dirty, onDirtyChange]);
  useEffect(() => { if (!busy && !dirty && !working && !builder.loading) void builder.reload(); }, [busy, sequence]);
  function close() { if (dirty) setConfirm(true); else onClose(); }
  return <Drawer open={active} onOpenChange={open => { if (!open) close(); }} className="orbit-detail-drawer orbit-config-drawer" ariaLabel="Workflow 设计方案" labels={{ close: "关闭方案" }}>
    <header className="orbit-drawer-header"><h2>Workflow 设计方案</h2><Button variant="ghost" size="icon" aria-label="关闭方案" onClick={close}><X size={18} /></Button></header>
    <div className="orbit-drawer-body ab-plan-drawer" data-drawer-no-drag>
      {confirm ? <UnsavedChangesDialog busy={busy || working} onCancel={() => setConfirm(false)} onDiscard={() => { actions.current?.discard(); onClose(); }} onSave={() => { void actions.current?.save().then(saved => { if (saved) onClose(); else setConfirm(false); }); }} /> : null}
      {builder.loading ? <p role="status">正在读取流程设计…</p> : null}
      {builder.error ? <p role="alert">{builder.error}</p> : null}
      <AgentBuilderProfile builder={builder} />
      <AgentBuilderWorkflowPlan session={builder.session} busy={busy || builder.busy} onReload={builder.reload} onBusy={setWorking} onDirtyChange={setDirty} actionsRef={actions} managed onMaterialize={onSave} onConfigureRole={onConfigureRole} onOpen={async id => onOpen(id)} />
    </div>
  </Drawer>;
}
