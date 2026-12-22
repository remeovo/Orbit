import { describe, expect, it } from "vitest";
import { collectWorkflowInputs } from "./WorkflowInputControl";

describe("collectWorkflowInputs", () => {
  it("uses declared IDs and preserves typed values and defaults", () => {
    expect(collectWorkflowInputs([
      { id: "amount", name: "金额", dataType: "number", required: true },
      { id: "includeTax", name: "含税", dataType: "boolean" },
      { id: "regions", name: "地区", dataType: "array", defaultValue: ["East"] },
      { id: "period", name: "月份", dataType: "string" },
    ], { amount: "12.5", includeTax: "false", unknown: "ignored" })).toEqual({ amount: 12.5, includeTax: false, regions: ["East"] });
  });

  it("rejects missing required values and invalid numbers", () => {
    const fields = [{ id: "amount", name: "金额", dataType: "number", required: true }] as const;
    expect(() => collectWorkflowInputs([...fields], { amount: "  " })).toThrow("金额 是必填输入。");
    expect(() => collectWorkflowInputs([...fields], { amount: "Infinity" })).toThrow("金额 必须是数字。");
  });
});
