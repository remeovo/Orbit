import { WorkspaceSelect } from "../../../../components/controls/WorkspaceSelect";
import type { NodeConfigInspectorProps } from "../types";

/** Code 节点语言和源码面板。 */
export function CodeInspector({ node, onChange }: NodeConfigInspectorProps) {
  if (node.kind !== "builtin" || node.type !== "code") return null;
  return (
    <>
      <label className="workflow-field"><span>语言</span><WorkspaceSelect value={node.config.language} onValueChange={selectedValue => onChange({ ...node, config: { ...node.config, language: selectedValue as typeof node.config.language } })}><option value="javascript">JavaScript</option><option value="python">Python</option></WorkspaceSelect></label>
      <label className="workflow-field"><span>代码</span><textarea rows={8} value={node.config.source} onChange={(event) => onChange({ ...node, config: { ...node.config, source: event.target.value } })} /></label>
      <div className="workflow-info-row"><span className="workflow-info-label">输入绑定</span><span className="workflow-info-val">{Object.keys(node.config.inputs).length} 个</span></div>
    </>
  );
}
