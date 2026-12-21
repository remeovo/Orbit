import { describe, expect, it } from "vitest";
import { builtinNodeRegistry } from "@orbit/workflow-core";
import { workflowNodeCatalog } from "./workflow-catalog";

describe("workflowNodeCatalog", () => {
  it("完全由 NodeDefinition registry 驱动", () => {
    expect(workflowNodeCatalog.map((item) => item.type)).toEqual(builtinNodeRegistry.list().map((item) => item.type));
    expect(workflowNodeCatalog.every((item) => item.definition.executor.id.startsWith("workflow."))).toBe(true);
  });
});
