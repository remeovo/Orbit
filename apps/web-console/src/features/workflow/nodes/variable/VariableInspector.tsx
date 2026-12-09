import { WorkspaceSelect } from "../../../../components/controls/WorkspaceSelect";
import { WorkspaceInput } from "../../../../components/controls/WorkspaceInput";
import { Button } from "../../../../components/beui/components/motion/button/base";
import type { NodeConfigInspectorProps } from "../types";

/** Variable 节点赋值摘要面板。 */
export function VariableInspector({ node, onChange, availableVariables }: NodeConfigInspectorProps) {
  if (node.kind !== "builtin" || node.type !== "variable") return null;
  return <><div className="workflow-field-group-title">变量赋值</div>{node.config.assignments.map((assignment, index) => {
    const value = assignment.value;
    const selectedId = value.kind === "variable"
      ? availableVariables.find((item) => JSON.stringify(item.ref) === JSON.stringify(value.ref))?.id ?? ""
      : "";
    return <div className="workflow-inline-fields" key={`${assignment.key}-${index}`}><WorkspaceInput value={assignment.key} onChange={(event) => onChange({ ...node, config: { assignments: node.config.assignments.map((item, itemIndex) => itemIndex === index ? { ...item, key: event.target.value } : item) } })} /><WorkspaceSelect value={selectedId} onValueChange={selectedValue => { const variable = availableVariables.find((item) => item.id === selectedValue); if (variable) onChange({ ...node, config: { assignments: node.config.assignments.map((item, itemIndex) => itemIndex === index ? { ...item, value: { kind: "variable", ref: variable.ref } } : item) } }); }}><option value="">选择变量</option>{availableVariables.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</WorkspaceSelect></div>;
  })}<Button type="button" className="btn btn-ghost btn-sm" variant="outline" size="sm" onClick={() => onChange({ ...node, config: { assignments: [...node.config.assignments, { key: `value${node.config.assignments.length + 1}`, value: { kind: "literal", value: "" } }] } })}>添加赋值</Button></>;
}
