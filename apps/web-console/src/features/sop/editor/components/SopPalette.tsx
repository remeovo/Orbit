import { WorkspaceInput } from "../../../../components/controls/WorkspaceInput";
import { Button } from "../../../../components/beui/components/motion/button/base";
import type { DragEvent } from "react";
import type { BuiltinNodeType } from "@orbit/workflow-core";
import { X } from "lucide-react";
import { useState } from "react";
import { sopNodeCatalog } from "../../lib/sop-catalog";

/** 由 NodeDefinition registry 驱动的节点库。 */
export function SopPalette({ open, onAdd, onClose }: { open: boolean; onAdd: (type: BuiltinNodeType) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  if (!open) return null;
  const startDrag = (event: DragEvent, type: BuiltinNodeType) => {
    event.dataTransfer.setData("application/sop-node", type);
    event.dataTransfer.effectAllowed = "move";
  };
  return (
    <aside className={`sop-pal ${open ? "is-open" : ""}`} aria-label="节点库">
      <div className="sop-panel-head">
        <div><div className="sop-pal-h">节点库</div><div className="sop-pal-hint">拖入画布，或点击添加</div></div>
        <Button variant="ghost" size="sm" type="button" className="sop-panel-close" aria-label="关闭节点库" onClick={onClose}><X aria-hidden="true" /></Button>
      </div>
      <label className="sop-palette-search"><WorkspaceInput aria-label="筛选节点库" placeholder="查找节点" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {sopNodeCatalog.filter((meta) => `${meta.label} ${meta.desc}`.toLowerCase().includes(query.toLowerCase())).map((meta) => {
        const Icon = meta.icon;
        return (
          <div key={meta.type} draggable onDragStart={(event) => startDrag(event, meta.type)}>
            <Button variant="ghost" size="sm" type="button" className="sop-pal-item" onClick={() => onAdd(meta.type)}>
              <span className="sop-pal-ic"><Icon width={16} height={16} aria-hidden="true" /></span>
              <span><span className="sop-pal-nm">{meta.label}</span><span className="sop-pal-ds">{meta.desc}</span></span>
            </Button>
          </div>
        );
      })}
    </aside>
  );
}
