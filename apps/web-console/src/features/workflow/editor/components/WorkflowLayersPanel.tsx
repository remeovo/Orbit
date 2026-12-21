import { WorkspaceInput } from "../../../../components/controls/WorkspaceInput";
import { Button } from "../../../../components/beui/components/motion/button/base";
import { useState } from "react";
import { Search, X } from "lucide-react";
import type { Node } from "@xyflow/react";
import type { WorkflowFlowData } from "../workflow-flow-adapter";
import { getWorkflowNodeMeta } from "../../lib/workflow-catalog";

/** 当前容器作用域的图层列表，可按名称或节点类型筛选并定位。 */
export function WorkflowLayersPanel({
  nodes,
  selectedIds,
  onSelect,
  onClose,
}: {
  nodes: Node<WorkflowFlowData>[];
  selectedIds: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const visible = nodes.filter((n) =>
    `${n.data.node.label} ${getWorkflowNodeMeta(n.data.node.type).label}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  return (
    <aside className="workflow-layers-panel" aria-label="流程图层">
      <header>
        <strong>
          图层 <small>{nodes.length}</small>
        </strong>
        <Button variant="ghost" size="sm"
          className="workflow-float-icon"
          aria-label="关闭图层"
          onClick={onClose}
        >
          <X size={15} />
        </Button>
      </header>
      <label className="workflow-layer-search">
        <Search size={13} />
        <WorkspaceInput
          aria-label="筛选图层"
          placeholder="查找节点"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="workflow-layer-items">
        {visible.map((node) => {
          const meta = getWorkflowNodeMeta(node.data.node.type);
          const Icon = meta.icon;
          return (
            <Button variant="ghost" size="sm"
              key={node.id}
              aria-pressed={selectedIds.has(node.id)}
              onClick={() => onSelect(node.id)}
            >
              <Icon size={14} />
              <span>{node.data.node.label}</span>
              <small>{meta.label}</small>
            </Button>
          );
        })}
        {visible.length === 0 && <p>没有匹配的节点</p>}
      </div>
    </aside>
  );
}
