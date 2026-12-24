import { WorkspaceInput } from "../../../../components/controls/WorkspaceInput";
import { Button } from "../../../../components/beui/components/motion/button/base";
import { useRef, useState } from "react";
import { WORKFLOW_PAYLOAD_LIMITS } from "@orbit/workflow-core";
import { MorphPopover, MorphPopoverContent, MorphPopoverTrigger } from "../../../../components/beui/components/motion/popover-morph";
import {
  Expand, Minimize2,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Check,
  FileJson,
  FlaskConical,
  Lock,
  Moon,
  MoreHorizontal,
  PackageCheck,
  Play,
  Sun,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { BrandMark } from "../../../../components/BrandMark";
import type { ThemeMode } from "../../../settings/lib/theme";
import type { WorkflowSaveState } from "../workflow-editor-types";

/** 自由画布的文档栏，低频文件、布局和运行操作收进菜单。 */
export function WorkflowToolbar(props: {
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  name: string;
  summary: string;
  theme: ThemeMode;
  saveState: WorkflowSaveState;
  saveMessage: string;
  debugMessage?: string;
  onThemeToggle: () => void;
  onNameChange: (value: string) => void;
  onSummaryChange: (value: string) => void;
  onBack: () => void;
  onValidate: () => void;
  onSave: () => void;
  onOpenLifecycle: () => void;
  onExportJson: () => void;
  onImportText: (text: string) => void;
  onImportError: (error: string) => void;
  onLayout: (direction: "LR" | "TB") => Promise<void>;
  onTogglePin: () => void;
  canTestNode: boolean;
  onTestNode: () => void;
  onRunDraft: () => void;
  onRunProduction: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  const importRequest = useRef(0);
  const status = {
    idle: "待保存",
    saving: "正在保存",
    saved: "已保存",
    error: "保存失败",
    conflict: "保存冲突",
  }[props.saveState];
  return (
    <header className="workflow-document-bar">
      <Button variant="ghost" size="sm"
        className="workflow-float-icon"
        aria-label="返回工作流列表"
        title="返回工作流"
        onClick={props.onBack}
      >
        <ArrowLeft size={15} />
      </Button>
      <span className="workflow-document-brand">
        <BrandMark size={21} />
      </span>
      <div className="workflow-document-identity">
        <small>Workflow</small>
        <WorkspaceInput
          aria-label="流程名称"
          value={props.name}
          onChange={(event) => props.onNameChange(event.target.value)}
        />
      </div>
      <span
        className={`workflow-document-save ${props.saveState}`}
        role="status"
        title={props.saveMessage}
      >
        <Check size={12} />
        <span>{status}</span>
      </span>
      <div className="workflow-document-spacer" />
      {props.onToggleFullscreen ? <Button variant="ghost" size="sm" type="button" className="workflow-float-icon" aria-label={props.fullscreen ? "退出全屏" : "全屏画布"} title={props.fullscreen ? "退出全屏" : "全屏画布"} onClick={props.onToggleFullscreen}>{props.fullscreen ? <Minimize2 size={16} /> : <Expand size={16} />}</Button> : null}
      {props.fullscreen ? <Button variant="ghost" size="sm"
        className="workflow-float-icon"
        aria-label={props.theme === "light" ? "切换深色主题" : "切换浅色主题"}
        title="切换主题"
        onClick={props.onThemeToggle}
      >
        {props.theme === "light" ? <Moon size={14} /> : <Sun size={14} />}
      </Button> : null}
      <MorphPopover open={menuOpen} onOpenChange={setMenuOpen}>
        <MorphPopoverTrigger>
          <Button variant="ghost" size="sm" type="button" className="workflow-float-icon" aria-label="更多流程操作" title="更多操作">
            <MoreHorizontal size={17} />
          </Button>
        </MorphPopoverTrigger>
        <MorphPopoverContent className="workflow-menu-content" align="end">
          <div onClick={(event) => {
            if ((event.target as HTMLElement).closest("button")) setMenuOpen(false);
          }}>
          <label className="workflow-menu-description">
            <span>流程说明</span>
            <textarea
              aria-label="流程描述"
              rows={2}
              value={props.summary}
              placeholder="添加流程说明"
              onChange={(event) => props.onSummaryChange(event.target.value)}
            />
          </label>
          <Button variant="ghost" size="sm" onClick={props.onValidate}>
            <TriangleAlert size={14} />
            检查流程
          </Button>
          {props.debugMessage && (
            <p className="workflow-menu-status" role="status">
              {props.debugMessage}
            </p>
          )}
          <hr />
          <Button variant="ghost" size="sm" onClick={() => void props.onLayout("LR")}>
            <ArrowRight size={14} />
            横向布局
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void props.onLayout("TB")}>
            <ArrowDown size={14} />
            纵向布局
          </Button>
          <Button variant="ghost" size="sm" onClick={props.onTogglePin}>
            <Lock size={14} />
            固定 / 取消固定选中节点
          </Button>
          <hr />
          <Button variant="ghost" size="sm" disabled={!props.canTestNode} onClick={props.onTestNode}>
            <FlaskConical size={14} />
            测试选中节点
          </Button>
          <Button variant="ghost" size="sm" onClick={props.onRunProduction}>
            <PackageCheck size={14} />
            运行发布版本
          </Button>
          <hr />
          <Button variant="ghost" size="sm" onClick={props.onExportJson}>
            <FileJson size={14} />
            查看 / 导出 JSON
          </Button>
          <Button variant="ghost" size="sm" className="workflow-menu-upload" onClick={() => importInput.current?.click()}>
            <Upload size={14} aria-hidden="true" /> 导入 JSON
          </Button>
          </div>
        </MorphPopoverContent>
      </MorphPopover>
      {/* 文件选择器返回时，操作菜单可能已经卸载。 */}
      <input
        ref={importInput}
        hidden
        aria-label="导入工作流 JSON"
        type="file"
        accept=".json,application/json"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!file) return;
          const request = ++importRequest.current;
          if (file.size > WORKFLOW_PAYLOAD_LIMITS.commandBytes) {
            props.onImportError(`工作流 JSON 文件不能超过 ${WORKFLOW_PAYLOAD_LIMITS.commandBytes / 1024 / 1024} MiB。`);
            return;
          }
          void file.text().then(text => {
            if (request === importRequest.current) props.onImportText(text);
          }, () => {
            if (request === importRequest.current) props.onImportError("无法读取工作流 JSON 文件。");
          });
        }}
      />
      <div className="workflow-document-actions">
        <Button
          className="btn btn-ghost btn-sm workflow-document-save-button" variant="outline" size="sm"
          disabled={
            props.saveState === "saving" || props.saveState === "conflict"
          }
          onClick={props.onSave}
        >
          保存
        </Button>
        <Button
          className="btn btn-ghost btn-sm workflow-document-publish" variant="outline" size="sm"
          onClick={props.onOpenLifecycle}
        >
          发布
        </Button>
        <Button className="btn btn-primary btn-sm" variant="primary" size="sm" onClick={props.onRunDraft}>
          <Play size={12} />
          运行<span className="workflow-run-draft-label">草稿</span>
        </Button>
      </div>
    </header>
  );
}
