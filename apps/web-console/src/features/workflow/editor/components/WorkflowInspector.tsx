import { WorkspaceInput } from "../../../../components/controls/WorkspaceInput";
import { Button } from "../../../../components/beui/components/motion/button/base";
import { Check, RotateCcw, Trash2, TriangleAlert, X } from "lucide-react";
import type { Edge, Node } from "@xyflow/react";
import type { AvailableVariable, WorkflowDiagnostic, WorkflowNode } from "@orbit/workflow-core";
import type { AgentVersionReferenceCatalog, WorkflowReferenceCatalog } from "../../nodes/types";
import type { WorkflowValidation } from "../../lib/workflow-validate";
import type { WorkflowFlowData, WorkflowFlowEdgeData } from "../workflow-flow-adapter";
import { WorkflowJsonPanel } from "./WorkflowJsonPanel";
import { WorkflowNodeInspector } from "./WorkflowNodeInspector";
import { WorkflowSelectionActions } from "./WorkflowSelectionActions";

/** 右侧检查器，根据 JSON、选择状态和诊断状态切换内容。 */
export function WorkflowInspector(props: {
  open: boolean;
  showJson: boolean;
  name: string;
  jsonText: string;
  jsonError: string | null;
  selectedNodeIds: Set<string>;
  selectedNode: Node<WorkflowFlowData> | null;
  selectedEdge: Edge<WorkflowFlowEdgeData> | null;
  scopeNodes: WorkflowNode[];
  currentWorkflowId: string;
  scopeDepth: number;
  workflowReferences: WorkflowReferenceCatalog;
  agentReferences: AgentVersionReferenceCatalog;
  validation: WorkflowValidation | null;
  availableVariables: AvailableVariable[];
  selectedDiagnostics: WorkflowDiagnostic[];
  onJsonTextChange: (text: string) => void;
  onImportJson: () => void;
  onCloseJson: () => void;
  onUpdateNode: (update: (node: WorkflowNode) => WorkflowNode) => void;
  onUpdateEdgeLabel: (label: string) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onClearValidation: () => void;
  onValidate: () => void;
  onFocusNode: (nodeId: string) => void;
  onToggleCollapsed: () => void;
  onEnterContainer: (nodeId: string) => void;
  onClose: () => void;
}) {
  if (!props.open) return null;
  let content;
  if (props.showJson) content = <WorkflowJsonPanel name={props.name} text={props.jsonText} error={props.jsonError} onTextChange={props.onJsonTextChange} onImport={props.onImportJson} onClose={props.onCloseJson} />;
  else if (props.selectedNodeIds.size > 1) content = <div className="workflow-insp-in"><div className="workflow-insp-h">批量操作</div><div className="workflow-info-row"><span className="workflow-info-label">已选节点</span><span className="workflow-info-val">{props.selectedNodeIds.size} 个</span></div><WorkflowSelectionActions onDuplicate={props.onDuplicate} onDelete={props.onDelete} /></div>;
  else if (props.selectedNode) content = <WorkflowNodeInspector node={props.selectedNode.data.node} scopeNodes={props.scopeNodes} currentWorkflowId={props.currentWorkflowId} scopeDepth={props.scopeDepth} workflowReferences={props.workflowReferences} agentReferences={props.agentReferences} availableVariables={props.availableVariables} diagnostics={props.selectedDiagnostics} collapsed={Boolean(props.selectedNode.data.collapsed)} onToggleCollapsed={props.onToggleCollapsed} onEnterContainer={props.onEnterContainer} onChange={(node) => props.onUpdateNode(() => node)} onDelete={props.onDelete} onDuplicate={props.onDuplicate} />;
  else if (props.selectedEdge) content = <div className="workflow-insp-in"><div className="workflow-insp-h">连线配置</div><label className="workflow-field"><span>分支标签</span><WorkspaceInput value={typeof props.selectedEdge.label === "string" ? props.selectedEdge.label : ""} onChange={(event) => props.onUpdateEdgeLabel(event.target.value)} /></label><div className="workflow-info-row"><span className="workflow-info-label">起点</span><span className="workflow-info-mono">{props.selectedEdge.source}:{props.selectedEdge.sourceHandle}</span></div><div className="workflow-info-row"><span className="workflow-info-label">终点</span><span className="workflow-info-mono">{props.selectedEdge.target}:{props.selectedEdge.targetHandle}</span></div><Button type="button" className="btn btn-ghost btn-sm workflow-del" onClick={props.onDelete} variant="outline" size="sm"><Trash2 aria-hidden="true" />删除连线</Button></div>;
  else content = <div className="workflow-insp-in"><div className="workflow-insp-h">流程校验</div>{props.validation ? <div className="workflow-valid">{props.validation.ok ? <div className="workflow-valid-ok"><Check width={14} height={14} aria-hidden="true" />校验通过</div> : <div className="workflow-valid-err"><TriangleAlert width={14} height={14} aria-hidden="true" />{props.validation.errors.length} 个问题</div>}{props.validation.diagnostics.map((item) => <Button variant="ghost" size="sm" type="button" key={`${item.code}-${item.message}`} className={`workflow-valid-item workflow-diagnostic-button ${item.severity === "error" ? "err" : "warn"}`} onClick={() => { if ("nodeId" in item.location) props.onFocusNode(item.location.nodeId); }}>{item.message}</Button>)}</div> : <div className="workflow-insp-empty">检查节点、连线和变量引用是否完整；选中节点或连线可在此编辑。</div>}<Button type="button" className="btn btn-primary" onClick={props.onValidate} variant="primary" size="sm">校验流程</Button>{props.validation ? <Button type="button" className="btn btn-ghost btn-sm workflow-del" onClick={props.onClearValidation} variant="outline" size="sm"><RotateCcw aria-hidden="true" />清除校验</Button> : null}</div>;
  return <aside className={`workflow-insp ${props.open ? "is-open" : ""} ${!props.selectedNode && !props.selectedEdge && !props.showJson && props.selectedNodeIds.size < 2 ? "is-summary" : ""}`} aria-label="节点与流程配置"><Button variant="ghost" size="sm" type="button" className="workflow-panel-close workflow-inspector-close" aria-label="关闭配置面板" onClick={props.onClose}><X aria-hidden="true" /></Button>{content}</aside>;
}
