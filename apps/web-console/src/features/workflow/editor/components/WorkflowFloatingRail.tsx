import { Button } from "../../../../components/beui/components/motion/button/base";
import { Layers, Plus, SlidersHorizontal, Terminal } from "lucide-react";

/** 沿画布左侧悬浮的面板入口，检查器停靠画布，图层与节点库按需浮出。 */
export function WorkflowFloatingRail({
  leftPanel,
  inspectorOpen,
  runOpen,
  onLayers,
  onPalette,
  onInspector,
  onRun,
}: {
  leftPanel: "layers" | "palette" | null;
  inspectorOpen: boolean;
  runOpen: boolean;
  onLayers: () => void;
  onPalette: () => void;
  onInspector: () => void;
  onRun: () => void;
}) {
  return (
    <nav className="workflow-floating-rail" aria-label="画布面板">
      <Button variant="ghost" size="sm"
        className="workflow-float-icon"
        aria-label="切换图层"
        title="图层"
        aria-pressed={leftPanel === "layers"}
        onClick={onLayers}
      >
        <Layers size={17} />
      </Button>
      <Button variant="ghost" size="sm"
        className="workflow-float-icon"
        aria-label="切换节点库"
        title="节点库"
        aria-pressed={leftPanel === "palette"}
        onClick={onPalette}
      >
        <Plus size={19} />
      </Button>
      <Button variant="ghost" size="sm"
        className="workflow-float-icon"
        aria-label="切换配置面板"
        title="配置"
        aria-pressed={inspectorOpen}
        onClick={onInspector}
      >
        <SlidersHorizontal size={17} />
      </Button>
      <i />
      <Button variant="ghost" size="sm"
        className="workflow-float-icon"
        aria-label="切换运行控制台"
        title="运行控制台"
        aria-pressed={runOpen}
        onClick={onRun}
      >
        <Terminal size={17} />
      </Button>
    </nav>
  );
}
