import { buildWorkflowFixture } from "../../../../../../../packages/workflow-core/test/fixtures/workflow-draft";
import { describe, expect, it } from "vitest";
import { routeWorkflowEdges } from "../../../../../src/features/workflow/editor/workflow-canvas-routing";
import {
  toFlowEdges,
  toFlowNodes,
  toWorkflowGraph,
} from "../../../../../src/features/workflow/editor/workflow-flow-adapter";
import { createLargeWorkflowFixture } from "../../../../../src/features/workflow/editor/workflow-performance-fixture";
import { Position } from "@xyflow/react";

describe("正式画布的端口路由", () => {
  it("保留业务端口、分支标签、运行状态，并且不将路径写入工作流", () => {
    const draft = buildWorkflowFixture({
      id: "routing",
      name: "route",
      summary: "",
      updatedAt: 1,
      nodes: [
        { id: "s", type: "start", label: "开始", position: { x: 0, y: 0 } },
        { id: "e", type: "end", label: "结束", position: { x: 400, y: 0 } },
      ],
      edges: [{ id: "se", source: "s", target: "e" }],
    });
    const nodes = toFlowNodes(draft);
    const edges = toFlowEdges(draft).map((edge) => ({
      ...edge,
      label: "成功",
      data: { ...edge.data!, runtimeTraversed: true },
    }));
    const [routed] = routeWorkflowEdges(nodes, edges);
    expect(routed.sourceHandle).toBe(edges[0].sourceHandle);
    expect(routed.targetHandle).toBe(edges[0].targetHandle);
    expect(routed.label).toBe("成功");
    expect(routed.data).toMatchObject({
      runtimeTraversed: true,
      route: { blocked: false },
    });
    expect(routed.data!.route!.points).toEqual([
      { x: 216, y: 50 },
      { x: 400, y: 50 },
    ]);
    expect(toWorkflowGraph(nodes, [routed]).edges[0]).not.toHaveProperty(
      "route",
    );
  });

  it("输入输出同名时仍从输出侧发出连线", () => {
    const draft = buildWorkflowFixture({
      id: "same-port",
      name: "route",
      summary: "",
      updatedAt: 1,
      nodes: [
        { id: "s", type: "template", label: "模板", position: { x: 0, y: 0 } },
        { id: "e", type: "end", label: "结束", position: { x: -400, y: 0 } },
      ],
      edges: [{ id: "se", source: "s", target: "e" }],
    });
    const nodes = toFlowNodes(draft);
    nodes[0].data.node.ports.outputs[0].id = "in";
    const edges = toFlowEdges(draft).map((edge) => ({
      ...edge,
      sourceHandle: "in",
    }));
    const [routed] = routeWorkflowEdges(
      nodes,
      edges,
      new Map([
        [
          "s",
          [
            { id: "in", type: "target", side: Position.Left },
            { id: "in", type: "source", side: Position.Right },
          ],
        ],
        ["e", [{ id: "in", type: "target", side: Position.Left }]],
      ]),
    );
    expect(routed.data!.route!.blocked).toBe(false);
    expect(routed.data!.route!.points[0]).toEqual({ x: 216, y: 50 });
  });

  it("200 节点 / 400 边路由保持可交互的计算预算", () => {
    const draft = createLargeWorkflowFixture();
    const started = performance.now();
    const routed = routeWorkflowEdges(toFlowNodes(draft), toFlowEdges(draft));
    expect(routed).toHaveLength(400);
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it("纵向排列从下方直连上方，不绕过节点整行", () => {
    const draft = buildWorkflowFixture({
      id: "vertical",
      name: "vertical",
      summary: "",
      updatedAt: 1,
      nodes: [
        { id: "s", type: "start", label: "开始", position: { x: 0, y: 0 } },
        { id: "e", type: "end", label: "结束", position: { x: 0, y: 200 } },
      ],
      edges: [{ id: "se", source: "s", target: "e" }],
    });
    const [edge] = routeWorkflowEdges(toFlowNodes(draft), toFlowEdges(draft));
    expect(edge.data!.route!.points).toEqual([
      { x: 108, y: 100 },
      { x: 108, y: 200 },
    ]);
  });
});
