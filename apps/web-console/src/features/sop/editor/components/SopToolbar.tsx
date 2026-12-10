import { WorkspaceInput } from "../../../../components/controls/WorkspaceInput";
import { Button } from "../../../../components/beui/components/motion/button/base";
import { useRef, useState } from "react";
import { MorphPopover, MorphPopoverContent, MorphPopoverTrigger } from "../../../../components/beui/components/motion/popover-morph";
import {
  Expand, Minimize2,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Check,
  Download,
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
import type { SopSaveState } from "../sop-editor-types";

/** 自由画布的单行文档栏，低频文件、布局和运行操作收进菜单。 */
export function SopToolbar(props: {
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  name: string;
  summary: string;
  theme: ThemeMode;
  saveState: SopSaveState;
  saveMessage: string;
  debugMessage?: string;
  legacyBackup: string | null;
  onThemeToggle: () => void;
  onNameChange: (value: string) => void;
  onSummaryChange: (value: string) => void;
  onBack: () => void;
  onValidate: () => void;
  onSave: () => void;
  onOpenLifecycle: () => void;
  onExportJson: () => void;
  onImportText: (text: string) => void;
  onLayout: (direction: "LR" | "TB") => Promise<void>;
  onTogglePin: () => void;
  canTestNode: boolean;
  onTestNode: () => void;
  onRunDraft: () => void;
  onRunProduction: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  const status = {
    idle: "待保存",
    saving: "正在保存",
    saved: "已保存",
    error: "保存失败",
    conflict: "保存冲突",
  }[props.saveState];
  const downloadBackup = () => {
    const url = URL.createObjectURL(
      new Blob([props.legacyBackup!], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "workflow-v1-backup.json";
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <header className="sop-document-bar">
      <Button variant="ghost" size="sm"
        className="sop-float-icon"
        aria-label="返回工作流列表"
        title="返回工作流"
        onClick={props.onBack}
      >
        <ArrowLeft size={15} />
      </Button>
      <span className="sop-document-brand">
        <BrandMark size={21} />
      </span>
      <div className="sop-document-identity">
        <small>工作流</small>
        <WorkspaceInput
          aria-label="流程名称"
          value={props.name}
          onChange={(event) => props.onNameChange(event.target.value)}
        />
      </div>
      <span
        className={`sop-document-save ${props.saveState}`}
        role="status"
        title={props.saveMessage}
      >
        <Check size={12} />
        <span>{status}</span>
      </span>
      <div className="sop-document-spacer" />
      {props.onToggleFullscreen ? <Button variant="ghost" size="sm" type="button" className="sop-float-icon" aria-label={props.fullscreen ? "退出全屏" : "全屏画布"} title={props.fullscreen ? "退出全屏" : "全屏画布"} onClick={props.onToggleFullscreen}>{props.fullscreen ? <Minimize2 size={16} /> : <Expand size={16} />}</Button> : null}
      {props.fullscreen ? <Button variant="ghost" size="sm"
        className="sop-float-icon"
        aria-label={props.theme === "light" ? "切换深色主题" : "切换浅色主题"}
        title="切换主题"
        onClick={props.onThemeToggle}
      >
        {props.theme === "light" ? <Moon size={14} /> : <Sun size={14} />}
      </Button> : null}
      <MorphPopover open={menuOpen} onOpenChange={setMenuOpen}>
        <MorphPopoverTrigger>
          <Button variant="ghost" size="sm" type="button" className="sop-float-icon" aria-label="更多流程操作" title="更多操作">
            <MoreHorizontal size={17} />
          </Button>
        </MorphPopoverTrigger>
        <MorphPopoverContent className="sop-menu-content" align="end">
          <div onClick={(event) => {
            if ((event.target as HTMLElement).closest("button")) setMenuOpen(false);
          }}>
          <label className="sop-menu-description">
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
            <p className="sop-menu-status" role="status">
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
          <Button variant="ghost" size="sm" className="sop-menu-upload" onClick={() => importInput.current?.click()}>
            <Upload size={14} aria-hidden="true" /> 导入 JSON
          </Button>
          <input
            ref={importInput}
            hidden
            aria-label="导入工作流 JSON"
            type="file"
            accept=".json,application/json"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void file.text().then(props.onImportText);
              event.target.value = "";
            }}
          />
          {props.legacyBackup && (
            <Button variant="ghost" size="sm" onClick={downloadBackup}>
              <Download size={14} />
              下载旧版备份
            </Button>
          )}
          </div>
        </MorphPopoverContent>
      </MorphPopover>
      <Button
        className="btn btn-ghost btn-sm sop-document-save-button" variant="outline" size="sm"
        disabled={
          props.saveState === "saving" || props.saveState === "conflict"
        }
        onClick={props.onSave}
      >
        保存
      </Button>
      <Button
        className="btn btn-ghost btn-sm sop-document-publish" variant="outline" size="sm"
        onClick={props.onOpenLifecycle}
      >
        发布
      </Button>
      <Button className="btn btn-primary btn-sm" variant="primary" size="sm" onClick={props.onRunDraft}>
        <Play size={12} />
        运行<span className="sop-run-draft-label">草稿</span>
      </Button>
    </header>
  );
}
