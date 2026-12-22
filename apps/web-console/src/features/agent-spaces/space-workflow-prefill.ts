import { stableSerialize, type WorkflowInputDefinition } from "@orbit/workflow-core";
import { collectWorkflowInputs } from "../workflow/runs/components/WorkflowInputControl";

/** 把原运行的 JSON 值转换为表单值。无法无损表达的参数继续用高级 JSON。 */
export function prefillWorkflowInputs(fields: WorkflowInputDefinition[], parameters: Record<string, unknown>) {
  const values = Object.fromEntries(fields.filter(field => Object.hasOwn(parameters, field.id)).map(field => {
    const input = parameters[field.id];
    return [field.id, field.dataType === "string" && typeof input === "string" ? input : JSON.stringify(input) ?? ""];
  }));
  const raw = JSON.stringify(parameters, null, 2);
  try {
    const advanced = stableSerialize(parameters) !== stableSerialize(collectWorkflowInputs(fields, values));
    return { values, raw, advanced };
  } catch {
    return { values, raw, advanced: true };
  }
}
