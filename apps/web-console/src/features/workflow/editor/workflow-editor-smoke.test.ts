import { buildWorkflowFixture } from "../../../../../../packages/workflow-core/test/fixtures/workflow-draft";
import { describe, expect, it } from "vitest";
import { getAvailableVariables } from "@orbit/workflow-core";
import { validateWorkflow } from "../lib/workflow-validate";
import { pasteSelection, serializeSelection } from "./workflow-clipboard";
import { buildWorkflowDraft, toFlowEdges, toFlowNodes } from "./workflow-flow-adapter";
import { pushHistory, undoHistory } from "./workflow-history";
import { layoutFlowGraph } from "./workflow-layout";

describe("WORKFLOW editor smoke", () => {
  it("覆盖连接、变量、复制、撤销、布局和校验", async () => {
    const imported = buildWorkflowFixture({
      id: "smoke", name: "Smoke", summary: "", updatedAt: 1,
      nodes: [{ id: "start", type: "start", label: "开始", position: { x: 0, y: 0 } }, { id: "step", type: "template", label: "处理", position: { x: 0, y: 100 } }, { id: "end", type: "end", label: "结束", position: { x: 0, y: 200 } }],
      edges: [{ id: "a", source: "start", target: "step" }, { id: "b", source: "step", target: "end" }],
    });
    const nodes = toFlowNodes(imported);
    const edges = toFlowEdges(imported);
    expect(getAvailableVariables(imported, "step").length).toBeGreaterThan(0);

    const copied = serializeSelection(imported.id, nodes, edges, new Set(["start", "step"]));
    let sequence = 0;
    expect(pasteSelection(copied, (prefix) => `${prefix}-smoke-${++sequence}`).nodes).toHaveLength(2);

    const history = pushHistory({ past: [], future: [] }, { nodes, edges });
    expect(undoHistory(history, { nodes: nodes.slice(1), edges: [] })?.snapshot.nodes).toHaveLength(3);

    const laidOut = await layoutFlowGraph(nodes, edges, "LR");
    const draft = buildWorkflowDraft(imported, imported.name, imported.summary, laidOut, edges);
    expect(validateWorkflow(draft).ok).toBe(true);
  });
});
