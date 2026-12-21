import { WorkspaceSelect } from "../../../../components/controls/WorkspaceSelect";
import { WorkspaceInput } from "../../../../components/controls/WorkspaceInput";
import { useMemo, useState } from "react";
import { stableSerialize, type AvailableVariable, type VariableRef } from "@orbit/workflow-core";

/** 支持搜索、类型和作用域分组的变量选择器。 */
export function VariableSelector({ variables, value, onChange }: { variables: AvailableVariable[]; value?: VariableRef; onChange: (value: VariableRef) => void }) {
  const [query, setQuery] = useState("");
  const selected = value ? variables.find((item) => stableSerialize(item.ref) === stableSerialize(value)) : undefined;
  const filtered = useMemo(() => variables.filter((item) => `${item.label} ${item.group} ${item.dataType}`.toLowerCase().includes(query.trim().toLowerCase())), [query, variables]);
  return (
    <div className="workflow-variable-selector">
      <WorkspaceInput value={query} placeholder="搜索变量…" onChange={(event) => setQuery(event.target.value)} />
      <WorkspaceSelect value={selected?.id ?? ""} onValueChange={selectedValue => { const item = variables.find((candidate) => candidate.id === selectedValue); if (item) onChange(item.ref); }}>
        <option value="">选择可用变量…</option>
        {filtered.map((item) => <option key={item.id} value={item.id}>{item.group} · {item.label} · {item.dataType}</option>)}
      </WorkspaceSelect>
      {value && !selected ? <div className="workflow-valid-item err">该变量引用已失效或在当前节点不可达。</div> : null}
    </div>
  );
}
