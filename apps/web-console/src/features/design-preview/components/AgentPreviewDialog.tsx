import { WorkspaceInput } from "../../../components/controls/WorkspaceInput";
import { Button } from "../../../components/beui/components/motion/button/base";
import { useState } from "react";
import { CenterMorphModal, CenterMorphModalContent } from "../../../components/beui/components/motion/center-morph-modal";
import { ArrowRight, Bot, Check, X } from "lucide-react";
import { sampleAgents } from "../design-data";

/** 演示配置与测试操作的模态窗口，关闭后丢弃本次编辑。 */
export function AgentPreviewDialog({
  agent,
  onClose,
  onTest,
}: {
  agent: (typeof sampleAgents)[number] | "new";
  onClose: () => void;
  onTest: () => void;
}) {
  const [name, setName] = useState(agent === "new" ? "" : agent.name);
  const [instructions, setInstructions] = useState(
    agent === "new" ? "" : agent.description,
  );
  const [saved, setSaved] = useState(false);

  return (
    <CenterMorphModal open onOpenChange={open => { if (!open) onClose(); }}>
      <CenterMorphModalContent
        portalContainer={typeof document === "undefined" ? undefined : document.querySelector<HTMLElement>(".design-lab") ?? undefined}
        className="preview-dialog"
        ariaLabel="Agent 配置预览"
        showCloseButton={false}
      >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setSaved(true);
        }}
      >
        <div className="dialog-heading">
          <span className="agent-card-icon">
            <Bot size={24} />
          </span>
          <Button variant="ghost" size="sm" type="button" aria-label="关闭 Agent 配置" onClick={onClose}>
            <X size={20} />
          </Button>
        </div>
        <span className="hero-eyebrow">AGENT / 配置</span>
        <h2>{agent === "new" ? "新建 Agent" : name}</h2>
        <p className="dialog-subtitle">设置 Agent 名称、职责与工作指令。</p>
        <label>
          Agent 名称
          <WorkspaceInput
            required
            maxLength={40}
            placeholder="例如：行业研究助手"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setSaved(false);
            }}
          />
        </label>
        <label>
          职责与指令
          <textarea
            required
            rows={4}
            placeholder="描述它的专长、工作方式和预期结果…"
            value={instructions}
            onChange={(event) => {
              setInstructions(event.target.value);
              setSaved(false);
            }}
          />
        </label>
        <p className="dialog-disclaimer">
          预览配置仅在当前窗口内有效，不会创建正式 Agent。
        </p>
        {saved && (
          <p className="dialog-saved" role="status">
            <Check size={15} />
            预览草稿已暂存，可以体验测试对话。
          </p>
        )}
        <div className="dialog-actions">
          <Button variant="ghost" size="sm" type="submit" className="scene-secondary">
            暂存预览草稿
          </Button>
          <Button variant="ghost" size="sm" type="button" className="workspace-primary" onClick={onTest}>
            体验测试对话 <ArrowRight size={16} />
          </Button>
        </div>
      </form>
      </CenterMorphModalContent>
    </CenterMorphModal>
  );
}
