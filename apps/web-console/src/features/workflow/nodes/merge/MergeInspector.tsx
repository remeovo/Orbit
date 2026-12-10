import { Checkbox } from "../../../../components/beui/components/motion/checkbox";
import { WorkspaceSelect } from "../../../../components/controls/WorkspaceSelect";
import type { NodeConfigInspectorProps } from "../types";
import { builtinNodeRegistry } from "@orbit/workflow-core";

/** Merge 上游 Parallel 关联与确定性聚合策略编辑器。 */
export function MergeInspector({ node, onChange, scopeNodes }: NodeConfigInspectorProps) {
  if (node.kind !== "builtin" || node.type !== "merge") return null;
  const parallelNodes = scopeNodes.filter((candidate) => candidate.kind === "builtin" && candidate.type === "parallel");
  const selectedExists = parallelNodes.some((candidate) => candidate.id === node.config.parallelNodeId);
  const updateConfig = (config: typeof node.config) => onChange({ ...node, config, ports: builtinNodeRegistry.get("merge")!.createPorts(config) });
  return (
    <>
      <div className="workflow-valid-item">等待关联并行节点的全部分支完成。每个结果包含 status 和 output/error；下游可据此判断是否需要修订或补偿。</div>
      <label className="workflow-field"><span>关联 Parallel</span><WorkspaceSelect value={node.config.parallelNodeId} onValueChange={selectedValue => updateConfig({ ...node.config, parallelNodeId: selectedValue })}>
        <option value="">选择同一作用域中的 Parallel</option>
        {!selectedExists && node.config.parallelNodeId ? <option value={node.config.parallelNodeId}>未找到：{node.config.parallelNodeId}</option> : null}
        {parallelNodes.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.label} · {candidate.id}</option>)}
      </WorkspaceSelect></label>
      {parallelNodes.length === 0 ? <div className="workflow-valid-item warn">当前作用域还没有 Parallel 节点。先添加 Parallel，再配置 Merge 关联。</div> : null}
      <label className="workflow-field"><span>聚合顺序</span><WorkspaceSelect value={node.config.strategy} onValueChange={selectedValue => updateConfig({ ...node.config, strategy: selectedValue as typeof node.config.strategy })}><option value="ordered">按分支声明顺序</option><option value="by-branch">按 branch id 输出</option></WorkspaceSelect></label>
      <label className="workflow-check-field"><Checkbox as="span" checked={node.config.allowMissing} onCheckedChange={checked => updateConfig({ ...node.config, allowMissing: checked })} /><span>允许缺失或跳过的分支结果</span></label>
    </>
  );
}
