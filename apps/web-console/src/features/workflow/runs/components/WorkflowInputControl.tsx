import type { WorkflowInputDefinition, WorkflowNode } from "@orbit/workflow-core";
import { WorkspaceInput } from "../../../../components/controls/WorkspaceInput";
import { WorkspaceSelect } from "../../../../components/controls/WorkspaceSelect";
import { UserInputError } from "../../../../lib/errors/error-factory";

/** 从草稿或固定版本读取开始节点声明的业务参数。 */
export function workflowInputFields(nodes: WorkflowNode[]): WorkflowInputDefinition[] {
  const start = nodes.find(node => node.kind === "builtin" && node.type === "start");
  return start?.kind === "builtin" && start.type === "start" ? start.config.inputs : [];
}

function parseInput(raw: string, field: WorkflowInputDefinition): unknown {
  if (!raw.trim()) return field.defaultValue;
  if (field.dataType === "number") {
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new UserInputError(`${field.name} 必须是数字。`);
    return value;
  }
  if (field.dataType === "boolean") {
    if (raw === "true") return true;
    if (raw === "false") return false;
    throw new UserInputError(`${field.name} 必须是 true 或 false。`);
  }
  if (field.dataType === "object" || field.dataType === "array") return JSON.parse(raw) as unknown;
  if (field.dataType === "any") {
    try { return JSON.parse(raw) as unknown; } catch { return raw; }
  }
  return raw;
}

/** 按字段 ID 从表单生成 Runtime 输入，保留发布版本的默认值。 */
export function collectWorkflowInputs(fields: WorkflowInputDefinition[], values: Record<string, string>): Record<string, unknown> {
  const entries: [string, unknown][] = [];
  for (const field of fields) {
    const value = parseInput(Object.hasOwn(values, field.id) ? values[field.id] : "", field);
    if (value === undefined && field.required) throw new UserInputError(`${field.name} 是必填输入。`);
    if (value !== undefined) entries.push([field.id, value]);
  }
  return Object.fromEntries(entries);
}

/** 在运行控制台和空间任务里共用同一组类型控件。 */
export function WorkflowInputControl({ field, value, onChange, disabled, compact }: {
  field: WorkflowInputDefinition; value: string; onChange: (value: string) => void; disabled?: boolean; compact?: boolean;
}) {
  const multiline = field.dataType === "object" || field.dataType === "array" || field.dataType === "any";
  return <label className={compact ? "grid min-w-0 gap-1 text-xs" : "workflow-run-field"}>
    <span>{field.name}{field.required ? <b aria-hidden="true"> *</b> : null}{compact ? null : <code>{field.dataType}</code>}</span>
    {compact && field.description ? <span className="text-muted-foreground">{field.description}</span> : null}
    {field.dataType === "boolean" ? (
      <WorkspaceSelect aria-label={field.name} disabled={disabled} value={value} onValueChange={onChange}>
        <option value="">未设置</option><option value="true">{compact ? "是" : "true"}</option><option value="false">{compact ? "否" : "false"}</option>
      </WorkspaceSelect>
    ) : multiline ? (
      <textarea aria-label={field.name} disabled={disabled} rows={2} value={value}
        className={compact ? "min-w-0 rounded-md border border-border bg-background p-2" : undefined}
        placeholder={field.dataType === "any" ? "文本或 JSON" : `${field.dataType} JSON`} onChange={event => onChange(event.target.value)} />
    ) : (
      <WorkspaceInput aria-label={field.name} disabled={disabled} type={field.dataType === "number" ? "number" : "text"}
        step={field.dataType === "number" ? "any" : undefined} value={value}
        placeholder={field.defaultValue === undefined ? (compact ? undefined : "输入测试值") : String(field.defaultValue)}
        onChange={event => onChange(event.target.value)} />
    )}
  </label>;
}
