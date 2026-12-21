/** Web Workflow 领域统一复用 workflow-core 契约，不在前端重复声明近似类型。 */
export type {
  BuiltinNodeType as WorkflowNodeType,
  WorkflowDraft as WorkflowDraft,
  WorkflowEdge as WorkflowEdge,
  WorkflowNode as WorkflowNode,
} from "@orbit/workflow-core";
