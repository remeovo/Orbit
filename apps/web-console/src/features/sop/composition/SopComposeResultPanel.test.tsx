import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { builtinNodeRegistry, type WorkflowDraft } from "@orbit/workflow-core";
import { SopComposeResultPanel } from "./SopComposeResultPanel";

it("预览显示实际字段来源、固定假值和版本，模型内容作为文本转义", () => {
  const draft: WorkflowDraft = {
    id: "new", name: "生成草稿", summary: "检查字段交接", schemaVersion: 2,
    revision: 0, createdAt: 1, updatedAt: 1, edges: [],
    nodes: [
      { kind: "builtin", type: "start", id: "start", label: "开始", version: 1, position: { x: 0, y: 0 }, ports: { inputs: [], outputs: [] }, config: { inputs: [{ id: "source", name: "待处理原文", dataType: "string" }] } },
      { kind: "builtin", type: "agent", id: "translate", label: "翻译", version: 1, position: { x: 0, y: 100 }, ports: { inputs: [], outputs: [] }, config: { ...builtinNodeRegistry.get("agent")!.createDefaultConfig(), inputBindings: {} } },
      { kind: "builtin", type: "agent", id: "review", label: "审校", version: 1, position: { x: 0, y: 200 }, ports: { inputs: [], outputs: [] }, config: {
        ...builtinNodeRegistry.get("agent")!.createDefaultConfig(), inputBindings: {
          original: { kind: "variable", ref: { scope: "workflow-input", inputId: "source" } },
          translation: { kind: "variable", ref: { scope: "node-output", nodeId: "translate", portId: "result", path: ["text"] } },
          enabled: { kind: "literal", value: false }, count: { kind: "literal", value: 0 }, payload: { kind: "literal", value: null },
        },
      } },
    ],
  };
  const html = renderToStaticMarkup(<SopComposeResultPanel result={{ status: "created", draft, attempts: [{ attempt: 1, diagnostics: [] }], diagnostics: [], missingCapabilities: [], selections: [{ nodeId: "review", agentVersionId: "v7", name: "审校", reason: "<script>alert(1)</script>" }] }} catalog={[{ id: "v7", agentProfileId: "reviewer", version: 7, name: "审校", description: "", instructions: [], outputSchema: {} }]} onOpen={() => {}} />);
  for (const label of ["待处理原文", "运行输入：待处理原文", "翻译 的结果 → text", "固定值：false", "固定值：0", "固定值：null", "审校 v7"]) expect(html).toContain(label);
  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;script&gt;");
});
