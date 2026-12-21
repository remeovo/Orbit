import { WorkspaceSelect } from "../../../../components/controls/WorkspaceSelect";
import { WorkspaceInput } from "../../../../components/controls/WorkspaceInput";
import { Button } from "../../../../components/beui/components/motion/button/base";
import { builtinNodeRegistry, type WorkflowDataType } from "@orbit/workflow-core";
import type { NodeConfigInspectorProps } from "../types";

/** Start 节点输入声明面板。 */
export function StartInspector({ node, onChange }: NodeConfigInspectorProps) {
  if (node.kind !== "builtin" || node.type !== "start") return null;
  return (
    <>
      <div className="workflow-field-group-title">工作流输入</div>
      {node.config.inputs.map((field, index) => <div className="workflow-inline-fields" key={field.id}><WorkspaceInput value={field.name} onChange={(event) => { const inputs = node.config.inputs.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item); const config = { inputs }; onChange({ ...node, config, ports: builtinNodeRegistry.get("start")!.createPorts(config) }); }} /><WorkspaceSelect value={field.dataType} onValueChange={selectedValue => { const inputs = node.config.inputs.map((item, itemIndex) => itemIndex === index ? { ...item, dataType: selectedValue as WorkflowDataType } : item); const config = { inputs }; onChange({ ...node, config, ports: builtinNodeRegistry.get("start")!.createPorts(config) }); }}>{["string", "number", "boolean", "object", "array"].map((type) => <option key={type}>{type}</option>)}</WorkspaceSelect><Button variant="ghost" size="sm" type="button" onClick={() => { const config = { inputs: node.config.inputs.filter((_, itemIndex) => itemIndex !== index) }; onChange({ ...node, config, ports: builtinNodeRegistry.get("start")!.createPorts(config) }); }}>×</Button></div>)}
      <Button type="button" className="btn btn-ghost btn-sm" variant="outline" size="sm" onClick={() => {
        const id = `input-${node.config.inputs.length + 1}`;
        const config = { ...node.config, inputs: [...node.config.inputs, { id, name: `输入 ${node.config.inputs.length + 1}`, dataType: "string" as const }] };
        onChange({ ...node, config, ports: builtinNodeRegistry.get("start")!.createPorts(config) });
      }}>添加输入字段</Button>
    </>
  );
}
