import { WorkspaceInput } from "../../../../components/controls/WorkspaceInput";
import { WorkspaceSelect } from "../../../../components/controls/WorkspaceSelect";
import type { NodeConfigInspectorProps } from "../types";
import { ValueOrVariableInput } from "../shared/ValueOrVariableInput";

/** HTTP 节点基础请求面板。 */
export function HttpInspector({ node, onChange, availableVariables }: NodeConfigInspectorProps) {
  if (node.kind !== "builtin" || node.type !== "http") return null;
  return (
    <>
      <label className="workflow-field"><span>方法</span><WorkspaceSelect value={node.config.method} onValueChange={selectedValue => onChange({ ...node, config: { ...node.config, method: selectedValue as typeof node.config.method } })}>{["GET", "POST", "PUT", "PATCH", "DELETE"].map((method) => <option key={method}>{method}</option>)}</WorkspaceSelect></label>
      <ValueOrVariableInput label="URL" value={node.config.url} variables={availableVariables} onChange={(url) => onChange({ ...node, config: { ...node.config, url } })} />
      <label className="workflow-field"><span>Credential ID</span><WorkspaceInput value={node.config.credential?.credentialId ?? ""} onChange={(event) => onChange({ ...node, config: { ...node.config, credential: event.target.value ? { credentialId: event.target.value, capability: "http:request" } : undefined } })} /></label>
      <label className="workflow-field"><span>请求体</span><textarea rows={3} value={node.config.body?.kind === "literal" ? JSON.stringify(node.config.body.value, null, 2) : ""} onChange={(event) => onChange({ ...node, config: { ...node.config, body: { kind: "literal", value: event.target.value } } })} /></label>
      <label className="workflow-field"><span>超时（ms）</span><WorkspaceInput type="number" min={1000} value={node.config.timeoutMs} onChange={(event) => onChange({ ...node, config: { ...node.config, timeoutMs: Number(event.target.value) } })} /></label>
    </>
  );
}
