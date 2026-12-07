import { MessageSquare, X } from "lucide-react";
import { Drawer } from "../../../components/beui/components/motion/drawer";
import { Button } from "../../../components/beui/components/motion/button/base";
import { Card, CardContent, CardHeader, CardTitle } from "../../../components/beui/components/motion/card";
import { AgentEditor, type AgentEditorProps } from "../../agents/components/AgentEditor";
import type { HealthStatus } from "../../../api/index";
import "../../agents/styles/workbench.css";

/** 在对话旁编辑已保存的 Agent，或查看 Orbit 默认运行时配置。 */
export function ChatAgentDrawer({ open, editor, health, onClose, onModels }: {
  open: boolean;
  editor?: Omit<AgentEditorProps, "onBack" | "onTestStatus">;
  health: HealthStatus | null;
  onClose: () => void;
  onModels: () => void;
}) {
  return (
    <Drawer open={open} onOpenChange={next => { if (!next) onClose(); }}
      className="orbit-detail-drawer orbit-config-drawer" ariaLabel="Agent 配置"
      labels={{ close: "关闭 Agent 配置" }} dismissable={!editor}>
      {editor ? (
        <div className="orbit-drawer-body chat-agent-editor" data-drawer-no-drag>
          <AgentEditor {...editor} key={editor.activeAgent?.id ?? "new"} backLabel="返回对话" onBack={onClose} onTestStatus={() => {}} />
        </div>
      ) : (
        <>
          <header className="orbit-drawer-header">
            <MessageSquare size={19} aria-hidden="true" /><h2>Orbit 配置</h2>
            <Button variant="ghost" size="icon" aria-label="关闭配置" onClick={onClose}><X size={18} /></Button>
          </header>
          <div className="orbit-drawer-body">
            <Card size="compact" className="orbit-drawer-card">
              <CardHeader><CardTitle as="h3">默认运行时</CardTitle></CardHeader>
              <CardContent>
                <dl className="orbit-detail-facts">
                  <dt>状态</dt><dd>{health?.ok ? "已连接" : "未连接"}</dd>
                  <dt>模型</dt><dd>跟随本地运行时配置</dd>
                </dl>
                <Button variant="outline" size="sm" onClick={onModels}>打开模型设置</Button>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </Drawer>
  );
}
