import { X } from "lucide-react";
import { Drawer } from "../../components/beui/components/motion/drawer";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkbenchRunDetails } from "./WorkbenchRunDetails";

/** 在对话中打开已关联运行的详情。 */
export function WorkbenchRunDrawer({ runId, active, onClose, onReplay, replayDisabled }: { runId: string; active: boolean; onClose: () => void; onReplay?: () => void; replayDisabled?: boolean }) {
  return <Drawer open={active} onOpenChange={open => { if (!open) onClose(); }} className="orbit-detail-drawer orbit-config-drawer" ariaLabel="运行详情" labels={{ close: "关闭结果" }}>
    <header className="orbit-drawer-header">
      <h2>运行详情</h2>
      <Button variant="ghost" size="icon" aria-label="关闭结果" onClick={onClose}><X size={18} /></Button>
    </header>
    <WorkbenchRunDetails key={runId} runId={runId} active={active} onReplay={onReplay} replayDisabled={replayDisabled} />
  </Drawer>;
}
