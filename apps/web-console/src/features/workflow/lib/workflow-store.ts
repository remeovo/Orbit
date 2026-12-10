import {
  WORKFLOW_SCHEMA_VERSION,
  builtinNodeRegistry,
  type BuiltinNodeType,
  type WorkflowDraft,
  type WorkflowNode,
} from "@orbit/workflow-core";

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 新建一份 workflow v2 草稿。 */
export function createWorkflowDraft(name = "未命名流程"): WorkflowDraft {
  const definition = builtinNodeRegistry.get("start")!;
  const config = definition.createDefaultConfig();
  const now = Date.now();
  return {
    schemaVersion: WORKFLOW_SCHEMA_VERSION,
    id: uid("workflow"),
    name,
    summary: "新建的 Workflow 草稿。",
    revision: 0,
    createdAt: now,
    updatedAt: now,
    nodes: [{
      kind: "builtin",
      id: uid("n"),
      type: "start",
      version: definition.version,
      label: definition.label,
      position: { x: 320, y: 40 },
      config,
      ports: definition.createPorts(config),
    }],
    edges: [],
  };
}

/** 给草稿追加一个注册表节点。 */
export function appendWorkflowNode(draft: WorkflowDraft, type: BuiltinNodeType, position: { x: number; y: number }): WorkflowDraft {
  const definition = builtinNodeRegistry.get(type)!;
  const config = definition.createDefaultConfig();
  return {
    ...draft,
    updatedAt: Date.now(),
    revision: draft.revision + 1,
    nodes: [...draft.nodes, {
      kind: "builtin",
      id: uid("n"),
      type,
      version: definition.version,
      label: definition.label,
      position,
      config,
      ports: definition.createPorts(config),
    // type、config 和 ports 均来自同一个注册表项，在动态类型边界恢复判别联合。
    } as WorkflowNode],
  };
}
