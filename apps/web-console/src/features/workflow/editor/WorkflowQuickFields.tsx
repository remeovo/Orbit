import { useState } from "react";
import type { WorkflowDraft } from "@orbit/workflow-core";

/** 在对话侧栏内编辑流程信息和节点名称。 */
export function WorkflowQuickFields({ draft, disabled, onChange }: {
  draft: WorkflowDraft; disabled: boolean; onChange: (draft: WorkflowDraft) => void;
}) {
  const [nodeId, setNodeId] = useState("");
  const node = draft.nodes.find(item => item.id === nodeId);
  const field = "w-full min-w-0 rounded-md border border-border bg-background px-2.5 py-1.5 text-sm focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 disabled:opacity-60";
  return <fieldset disabled={disabled} className="grid min-w-0 gap-3">
    <label className="grid gap-1 text-sm">流程名称
      <input className={field} value={draft.name} maxLength={120} onChange={event => onChange({ ...draft, name: event.target.value })} />
    </label>
    <label className="grid gap-1 text-sm">流程说明
      <textarea className={field} value={draft.summary} maxLength={500} rows={2} onChange={event => onChange({ ...draft, summary: event.target.value })} />
    </label>
    {draft.nodes.length ? <>
      <label className="grid gap-1 text-sm">节点
        <select className={field} value={node?.id ?? ""} onChange={event => setNodeId(event.target.value)}>
          <option value="">选择要改名的节点</option>
          {draft.nodes.map(item => <option key={item.id} value={item.id}>{item.label} · {item.type}</option>)}
        </select>
      </label>
      {node ? <label className="grid gap-1 text-sm">节点名称
        <input className={field} value={node.label} maxLength={120} onChange={event => {
          const label = event.target.value;
          onChange({ ...draft, nodes: draft.nodes.map(item => item.id === node.id ? { ...item, label } : item) });
        }} />
      </label> : null}
    </> : null}
  </fieldset>;
}
