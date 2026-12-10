import { ReactFlowProvider } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { WorkflowCanvasShell } from "../editor/components/WorkflowCanvasShell";
import type { WorkflowCanvasProps } from "../editor/workflow-editor-types";

/** Workflow 编排画布薄入口。 */
export function WorkflowCanvas(props: WorkflowCanvasProps) {
  return <ReactFlowProvider><WorkflowCanvasShell {...props} /></ReactFlowProvider>;
}
