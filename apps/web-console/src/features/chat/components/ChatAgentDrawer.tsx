import { Drawer } from "../../../components/beui/components/motion/drawer";
import { AgentEditor, type AgentEditorProps } from "../../agents/components/AgentEditor";
import "../../agents/styles/workbench.css";

/** Edits a configured Agent beside the conversation. */
export function ChatAgentDrawer({ open, editor, onClose }: {
  open: boolean;
  editor: Omit<AgentEditorProps, "onBack" | "onTestStatus">;
  onClose: () => void;
}) {
  return <Drawer open={open} onOpenChange={next => { if (!next) onClose(); }}
    className="orbit-detail-drawer orbit-config-drawer" ariaLabel="Agent 配置"
    labels={{ close: "关闭 Agent 配置" }} dismissable={false}>
    <div className="orbit-drawer-body chat-agent-editor" data-drawer-no-drag>
      <AgentEditor {...editor} key={editor.activeAgent?.id ?? "new"} backLabel="返回对话" onBack={onClose} onTestStatus={() => {}} />
    </div>
  </Drawer>;
}
