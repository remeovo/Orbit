import {
  WORKFLOW_SCHEMA_VERSION, builtinNodeRegistry, normalizeWorkflowDraft,
  type BuiltinNodeType, type WorkflowDraft, type WorkflowNode,
} from "../../src/index.js";

type FixtureNode = Pick<WorkflowNode, "id" | "label" | "position"> & {
  type: BuiltinNodeType;
  condition?: string;
  note?: string;
};

type FixtureEdge = { id: string; source: string; target: string; sourceHandle?: string; targetHandle?: string; label?: string };

/** 测试用图简写。节点和端口由当前注册表生成。 */
export function buildWorkflowFixture(input: {
  id: string; name: string; summary?: string; updatedAt: number;
  nodes: FixtureNode[]; edges: FixtureEdge[];
}): WorkflowDraft {
  const nodes = input.nodes.map(({ id, label, position, type, condition, note }) => {
    const definition = builtinNodeRegistry.get(type)!;
    const defaults = definition.createDefaultConfig();
    const config = type === "condition" && condition ? { ...defaults, expression: condition }
      : type === "template" ? { ...defaults, template: note ?? label } : defaults;
    return { kind: "builtin", id, label, position, type, version: definition.version,
      description: note, config, ports: definition.createPorts(config) } as WorkflowNode;
  });
  const byId = new Map(nodes.map(node => [node.id, node]));
  const edges = input.edges.map(edge => ({
    id: edge.id,
    source: { nodeId: edge.source, portId: edge.sourceHandle ?? byId.get(edge.source)!.ports.outputs[0]?.id ?? "out" },
    target: { nodeId: edge.target, portId: edge.targetHandle ?? byId.get(edge.target)!.ports.inputs[0]?.id ?? "in" },
    label: edge.label,
    status: "valid" as const,
  }));
  return normalizeWorkflowDraft({ schemaVersion: WORKFLOW_SCHEMA_VERSION, id: input.id, name: input.name,
    summary: input.summary ?? "", revision: 0, createdAt: input.updatedAt, updatedAt: input.updatedAt, nodes, edges });
}
