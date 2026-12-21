import { WorkspaceInput } from "../../../../components/controls/WorkspaceInput";
import { Button } from "../../../../components/beui/components/motion/button/base";
import type { DragEvent } from "react";
import type { BuiltinNodeType } from "@orbit/workflow-core";
import { X } from "lucide-react";
import { useState } from "react";
import { workflowNodeCatalog } from "../../lib/workflow-catalog";

/** 由 NodeDefinition registry 驱动的节点库。 */
export function WorkflowPalette({ open, onAdd, onClose }: { open: boolean; onAdd: (type: BuiltinNodeType) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  if (!open) return null;
  const startDrag = (event: DragEvent, type: BuiltinNodeType) => {
    event.dataTransfer.setData("application/workflow-node", type);
    event.dataTransfer.effectAllowed = "move";
  };
  return (
    <aside className={`workflow-pal ${open ? "is-open" : ""}`} aria-label="节点库">
      <div className="workflow-panel-head">
        <div><div className="workflow-pal-h">节点库</div><div className="workflow-pal-hint">拖入画布，或点击添加</div></div>
        <Button variant="ghost" size="sm" type="button" className="workflow-panel-close" aria-label="关闭节点库" onClick={onClose}><X aria-hidden="true" /></Button>
      </div>
      <label className="workflow-palette-search"><WorkspaceInput aria-label="筛选节点库" placeholder="查找节点" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {workflowNodeCatalog.filter((meta) => `${meta.label} ${meta.desc}`.toLowerCase().includes(query.toLowerCase())).map((meta) => {
        const Icon = meta.icon;
        return (
          <div key={meta.type} draggable onDragStart={(event) => startDrag(event, meta.type)}>
            <Button variant="ghost" size="sm" type="button" className="workflow-pal-item" onClick={() => onAdd(meta.type)}>
              <span className="workflow-pal-ic"><Icon width={16} height={16} aria-hidden="true" /></span>
              <span><span className="workflow-pal-nm">{meta.label}</span><span className="workflow-pal-ds">{meta.desc}</span></span>
            </Button>
          </div>
        );
      })}
    </aside>
  );
}
