import { WorkspaceInput } from "../../../../components/controls/WorkspaceInput";
import type { NodeConfigInspectorProps } from "../types";

/** Tool 节点工具 identity 面板。 */
export function ToolInspector({ node, onChange, availableVariables }: NodeConfigInspectorProps) {
  if (node.kind !== "builtin" || node.type !== "tool") return null;
  const firstVariable = availableVariables[0];
  return <><label className="workflow-field"><span>工具 ID</span><WorkspaceInput value={node.config.toolId} placeholder="web_search / code_runner" onChange={(event) => onChange({ ...node, config: { ...node.config, toolId: event.target.value } })} /></label><label className="workflow-field"><span>参数名</span><WorkspaceInput placeholder="query" onBlur={(event) => { const key = event.target.value.trim(); if (key && firstVariable) onChange({ ...node, config: { ...node.config, arguments: { ...node.config.arguments, [key]: { kind: "variable", ref: firstVariable.ref } } } }); }} /></label><div className="workflow-info-row"><span className="workflow-info-label">已绑定参数</span><span className="workflow-info-val">{Object.keys(node.config.arguments).length}</span></div></>;
}
