import type { WorkflowDraft, WorkflowInputDefinition } from "@orbit/workflow-core";
import { WorkspaceInput } from "../../../../components/controls/WorkspaceInput";
import { WorkspaceSelect } from "../../../../components/controls/WorkspaceSelect";
import { UserInputError } from "../../../../lib/errors/error-factory";

/** 读取工作流入口定义的运行输入。 */
export function workflowRunFields(draft: WorkflowDraft): WorkflowInputDefinition[] {
  const start = draft.nodes.find((node) => node.kind === "builtin" && node.type === "start");
  return start?.config.inputs ?? [];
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

/** 将表单输入转换为 Runtime 使用的字段 ID 和类型。 */
export function collectWorkflowRunInputs(fields: WorkflowInputDefinition[], values: Record<string, string>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of fields) {
    const value = parseInput(values[field.id] ?? "", field);
    if (value === undefined && field.required) throw new UserInputError(`${field.name} 是必填输入。`);
    if (value !== undefined) result[field.id] = value;
  }
  return result;
}

/** 草稿和画布共用的运行输入控件。 */
export function WorkflowRunInput({ field, value, disabled, onChange }: {
  field: WorkflowInputDefinition; value: string; disabled?: boolean; onChange: (value: string) => void;
}) {
  const multiline = field.dataType === "object" || field.dataType === "array" || field.dataType === "any";
  return (
    <label className="workflow-run-field">
      <span>{field.name}{field.required ? <b>*</b> : null}<code>{field.dataType}</code></span>
      {field.dataType === "boolean" ? (
        <WorkspaceSelect disabled={disabled} aria-label={field.name} value={value} onValueChange={(nextValue) => onChange(nextValue)}><option value="">未设置</option><option value="true">true</option><option value="false">false</option></WorkspaceSelect>
      ) : multiline ? (
        <textarea disabled={disabled} aria-label={field.name} rows={2} value={value} placeholder={field.dataType === "any" ? "文本或 JSON" : `${field.dataType} JSON`} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <WorkspaceInput disabled={disabled} aria-label={field.name} type={field.dataType === "number" ? "number" : "text"} value={value} placeholder={field.defaultValue === undefined ? "输入测试值" : String(field.defaultValue)} onChange={(event) => onChange(event.target.value)} />
      )}
    </label>
  );
}
