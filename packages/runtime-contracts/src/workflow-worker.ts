import { isWorkflowDraft, type BuiltinWorkflowNode, type VariableRef } from "@orbit/workflow-core";
import type { StartWorkflowRunCommand } from "./workflow.js";

export const WORKFLOW_WORKER_API = "/internal/workflow-worker";
export const WORKFLOW_WORKER_CHECKPOINT_VERSION = 1;

/** 已确认的固定 Agent 业务输出。节点计划和输入绑定由同一份队列命令固定。 */
export type WorkflowWorkerCheckpoint = { nodeId: string; result: Record<string, unknown> };

/** 运行归 BFF 所有。每次领取使用独立、可撤销的 Runtime 尝试 ID。 */
export type WorkflowWorkerLease = {
  runId: string;
  attemptId: string;
  command: StartWorkflowRunCommand;
  /** 有该字段的任务须在执行后续节点前持久化当前 Agent 输出。 */
  checkpoints?: WorkflowWorkerCheckpoint[];
};

/** 跨机重试仅允许固定模型且无工具、无 Skill 的本地草稿执行。 */
export function isLeasableWorkflow(command: StartWorkflowRunCommand): boolean {
  if (command.mode !== "draft" || !isWorkflowDraft(command.workflow) || command.targetNodeId
    || command.workflowDependencies?.length || command.approvalPolicyIds?.length) return false;
  return command.workflow.nodes.length > 0 && command.workflow.nodes.every(node => {
    if (node.kind !== "builtin") return false;
    if (node.type !== "agent") return ["start", "end", "template", "variable", "condition"].includes(node.type);
    const version = command.agentDependencies?.find(item => item.id === node.config.agentVersionId && item.agentProfileId === node.config.agentProfileId);
    return Boolean(version?.modelId && !version.toolPolicy.allowedToolIds.length && !version.skillPolicy.bindings.length);
  });
}

/** 只为无分支串行 Agent 流程复用输出，且所有输入须来自不可变任务或已完成节点。 */
export function workflowWorkerCheckpointNodes(command: StartWorkflowRunCommand): BuiltinWorkflowNode<"agent">[] {
  if (!isLeasableWorkflow(command) || !isWorkflowDraft(command.workflow)) return [];
  const { nodes, edges } = command.workflow;
  if (nodes.length < 3 || edges.length !== nodes.length - 1) return [];
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const outgoing = new Map(edges.map(edge => [edge.source.nodeId, edge]));
  const start = nodes.find(node => node.kind === "builtin" && node.type === "start");
  if (!start || start.disabled || nodeById.size !== nodes.length || outgoing.size !== edges.length) return [];
  const prefix = new Set([start.id]);
  const fromStableInput = (ref: VariableRef) => ref.scope === "workflow-input" || (ref.scope === "node-output" && prefix.has(ref.nodeId));
  const agents: BuiltinWorkflowNode<"agent">[] = [];
  let previous = start.id;
  for (let index = 1; index < nodes.length; index++) {
    const edge = outgoing.get(previous);
    if (!edge || edge.status === "needs-repair" || edge.source.portId !== (index === 1 ? "out" : "result") || edge.target.portId !== "in") return [];
    const node = nodeById.get(edge.target.nodeId);
    if (!node || node.kind !== "builtin" || node.disabled || prefix.has(node.id)) return [];
    if (index === nodes.length - 1) {
      return node.type === "end" && node.config.outputs.every(({ value }) => !value || fromStableInput(value)) ? agents : [];
    }
    if (node.type !== "agent" || (node.execution?.onError && node.execution.onError !== "fail")) return [];
    if (!Object.values(node.config.inputBindings).every(binding => binding.kind === "literal" || fromStableInput(binding.ref))) return [];
    agents.push(node);
    prefix.add(node.id);
    previous = node.id;
  }
  return [];
}
