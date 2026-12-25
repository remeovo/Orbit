import { useState } from "react";
import { Bot, MessageSquare, X } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "../components/beui/components/motion/card";
import { Button } from "../components/beui/components/motion/button/base";
import { Drawer } from "../components/beui/components/motion/drawer";
import { WorkspaceDisclosure } from "../components/controls/WorkspaceDisclosure";
import { AgentList, type AgentListProps } from "../features/agents/components/AgentList";
import type { AgentProfile } from "../api/index";
import "../features/agents/styles/collection.css";

/** Agent 目录提供创建入口、只读详情和对话导航。 */
export function AgentView({ requestedAgentId, onCloseRequestedAgent, onChat, onEvaluate, ...props }: Omit<AgentListProps, "onOpen"> & {
  requestedAgentId?: string | null;
  onCloseRequestedAgent: () => void;
  onChat: (agent: AgentProfile) => void;
  onEvaluate?: (id: string) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = props.agents.find(agent => agent.id === (requestedAgentId ?? selectedId));
  function close() {
    setSelectedId(null);
    onCloseRequestedAgent();
  }

  return (
    <>
      <AgentList {...props} onOpen={agent => { onCloseRequestedAgent(); setSelectedId(agent.id); }} />
      <Drawer
        open={props.active && Boolean(selected)}
        onOpenChange={open => { if (!open) close(); }}
        ariaLabel="Agent 详情"
        labels={{ close: "关闭 Agent 详情" }}
        className="orbit-detail-drawer"
      >
        {selected ? (
          <>
            <header className="orbit-drawer-header">
              <Bot size={19} aria-hidden="true" /><h2>{selected.name}</h2>
              <Button variant="ghost" size="icon" aria-label="关闭详情" onClick={close}><X size={18} /></Button>
            </header>
            <div className="orbit-drawer-body">
              <Card size="compact" className="orbit-drawer-card">
                <CardHeader><CardTitle as="h3">基本信息</CardTitle></CardHeader>
                <CardContent>
                  {selected.description ? <p>{selected.description}</p> : null}
                  <dl className="orbit-detail-facts">
                    <dt>模型</dt><dd>{selected.configuration?.modelId || "运行时默认"}</dd>
                    <dt>技能</dt><dd>{selected.skills.map(skill => skill.skillId).join("、") || "无"}</dd>
                    <dt>工具</dt><dd>{selected.configuration?.allowedToolIds?.join("、") || "无"}</dd>
                  </dl>
                  {selected.systemPrompt ? <WorkspaceDisclosure label="系统提示词"><p className="agent-detail-prompt">{selected.systemPrompt}</p></WorkspaceDisclosure> : null}
                </CardContent>
              </Card>
            </div>
            <footer className="orbit-drawer-footer">
              {onEvaluate && <Button variant="outline" size="sm" onClick={() => { close(); onEvaluate(selected.id); }}>版本评测</Button>}
              <Button variant="primary" size="sm" onClick={() => { close(); onChat(selected); }}>
                <MessageSquare size={16} aria-hidden="true" />在对话中打开
              </Button>
            </footer>
          </>
        ) : null}
      </Drawer>
    </>
  );
}
