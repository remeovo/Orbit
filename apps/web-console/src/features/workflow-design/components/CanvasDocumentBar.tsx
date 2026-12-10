import { Button } from "../../../components/beui/components/motion/button/base";
import {
  ArrowDownToLine,
  ArrowLeft,
  Check,
  ChevronDown,
  Play,
  RotateCcw,
} from "lucide-react";
import { BrandMark } from "../../../components/BrandMark";
import type { CanvasDirection } from "../canvas-design-data";

/** 文档导航和示例文件操作，保持画布顶栏只有一层。 */
export function CanvasDocumentBar({
  direction,
  runOpen,
  onReset,
  onExport,
  onToggleRun,
  onShowRun,
}: {
  direction: CanvasDirection;
  runOpen: boolean;
  onReset: () => void;
  onExport: () => void;
  onToggleRun: () => void;
  onShowRun: () => void;
}) {
  return (
    <header className="wc-document-bar">
      <a className="wc-document-home" href="/studio" aria-label="返回工作台">
        <BrandMark size={20} />
      </a>
      <span className="wc-top-divider" />
      <a className="wc-document-back" href="/studio" title="返回工作台">
        <ArrowLeft size={13} />
      </a>
      <div className="wc-document-name">
        <span>
          个人空间 <span>/</span> 工作流
        </span>
        <strong>
          研究简报
          <ChevronDown size={12} />
          <small>草稿</small>
        </strong>
      </div>
      <span className="wc-document-save">
        <Check size={12} />
        示例画布
      </span>
      {direction === "console" && (
        <div className="wc-document-tabs">
          <span className="is-active">编辑器</span>
          <Button variant="ghost" size="sm" onClick={() => onShowRun()}>运行记录</Button>
        </div>
      )}
      <div className="wc-document-actions">
        <Button variant="ghost" size="sm"
          className="wc-icon"
          title="恢复示例"
          aria-label="恢复示例"
          onClick={onReset}
        >
          <RotateCcw size={14} />
        </Button>
        <Button variant="ghost" size="sm"
          className="wc-icon"
          title="导出示例 JSON"
          aria-label="导出示例 JSON"
          onClick={onExport}
        >
          <ArrowDownToLine size={14} />
        </Button>
        <span className="wc-top-divider" />
        <Button variant="ghost" size="sm"
          className="wc-run-button"
          aria-expanded={runOpen}
          onClick={() => onToggleRun()}
        >
          <Play size={12} />
          运行示例
        </Button>
      </div>
    </header>
  );
}
