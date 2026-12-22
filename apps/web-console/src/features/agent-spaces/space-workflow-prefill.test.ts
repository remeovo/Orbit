import { expect, it } from "vitest";
import type { WorkflowInputDefinition } from "@orbit/workflow-core";
import { collectWorkflowInputs } from "../workflow/runs/components/WorkflowInputControl";
import { prefillWorkflowInputs } from "./space-workflow-prefill";

const fields: WorkflowInputDefinition[] = [
  { id: "text", name: "文本", dataType: "string" },
  { id: "number", name: "数字", dataType: "number" },
  { id: "flag", name: "开关", dataType: "boolean" },
  { id: "data", name: "可选值", dataType: "any" },
];

it("keeps zero, false and JSON-looking strings when reusing a typed form", () => {
  const previous = { text: "2026-12", number: 0, flag: false, data: "true" };
  const result = prefillWorkflowInputs(fields, previous);
  expect(result.advanced).toBe(false);
  expect(collectWorkflowInputs(fields, result.values)).toEqual(previous);
});

it("keeps exact input in JSON if the typed form would discard a field or supply a default", () => {
  for (const previous of [{ text: "", extra: { list: [] } }, {}]) {
    const withDefault: WorkflowInputDefinition[] = [{ ...fields[0], defaultValue: "2026-12" }];
    const result = prefillWorkflowInputs(withDefault, previous);
    expect(result.advanced).toBe(true);
    expect(JSON.parse(result.raw)).toEqual(previous);
  }
});
