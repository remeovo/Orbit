import { Button } from "../../../../components/beui/components/motion/button/base";
import { Copy, Trash2 } from "lucide-react";

/** 节点选择操作区。 */
export function WorkflowSelectionActions({ onDuplicate, onDelete }: { onDuplicate: () => void; onDelete: () => void }) {
  return (
    <div className="workflow-action-row">
      <Button type="button" className="btn btn-ghost btn-sm" variant="outline" size="sm" onClick={onDuplicate}><Copy width={13} height={13} aria-hidden="true" />复制</Button>
      <Button type="button" className="btn btn-ghost btn-sm workflow-del" variant="outline" size="sm" onClick={onDelete}><Trash2 width={13} height={13} aria-hidden="true" />删除</Button>
    </div>
  );
}
