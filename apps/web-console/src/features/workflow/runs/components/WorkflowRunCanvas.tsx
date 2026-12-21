import { Button } from "../../../../components/beui/components/motion/button/base";
import { useEffect } from "react";
import { ReactFlowProvider, useReactFlow } from "@xyflow/react";
import type { WorkflowDraft, WorkflowNode, WorkflowRunSnapshot } from "@orbit/workflow-core";
import type { ThemeMode } from "../../../settings/lib/theme";
import { useWorkflowEditor } from "../../editor/use-workflow-editor";
import { WorkflowCanvasViewport } from "../../editor/components/WorkflowCanvasViewport";
import { WorkflowContainerScopeBar } from "../../editor/components/WorkflowContainerScopeBar";

function RunCanvas({ definition, run, theme, onSelect }: {
  definition: WorkflowDraft; run: WorkflowRunSnapshot | null; theme: ThemeMode;
  onSelect: (node: WorkflowNode | null) => void;
}) {
  const editor = useWorkflowEditor(definition, true);
  const flow = useReactFlow();
  useEffect(() => { onSelect(editor.selectedNode?.data.node ?? null); }, [editor.selectedNode?.id, onSelect]);
  return <div className="workflow-main">
    <WorkflowContainerScopeBar crumbs={editor.scopeCrumbs} onNavigate={editor.navigateToScope} onExit={editor.exitContainer} />
    <WorkflowCanvasViewport editor={editor} theme={theme} panMode={false} onInspect={() => {}} readOnly run={run} />
    <Button variant="ghost" size="sm" type="button" className="workflow-run-fit" onClick={() => { void flow.fitView({ padding: 0.25, maxZoom: 0.9 }); }}>适合窗口</Button>
  </div>;
}

/** 独立于编辑草稿的只读执行画布；容器内部仍可导航查看。 */
export function WorkflowRunCanvas(props: Parameters<typeof RunCanvas>[0]) {
  return <ReactFlowProvider><RunCanvas {...props} /></ReactFlowProvider>;
}
