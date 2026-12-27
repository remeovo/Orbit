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
  archiveToolId?: string;
};

/** Worker 外部写入仅允许一个显式配置的合同归档 MCP。 */
export function workflowWorkerArchiveToolId(server: string | undefined) {
  if (!server) return undefined;
  if (!/^[a-z](?:[a-z0-9_]{0,30}[a-z0-9])?$/.test(server)) throw new Error("Invalid Workflow Worker archive MCP server name");
  return `mcp__${server}__archive_contract`;
}

/** BFF 为一个可能已派发的外部写入保留的操作身份。 */
export type WorkflowWorkerArchiveOperation = { operationId: string; inputHash: string; binding: string; receipt?: string };

/** 只有首次持久化写入意图的调用能得到派发许可，丢失应答也不会再次签发。 */
export type WorkflowWorkerArchiveDispatch = WorkflowWorkerArchiveOperation & { mayWrite: boolean };

/** 校验原操作、输入和回执，供本地恢复与租约 Worker 共同使用。 */
export function verifiedWorkflowArchiveReceipt(output: unknown, write: Pick<WorkflowWorkerArchiveOperation, "operationId" | "inputHash">): string | undefined {
  if (!output || typeof output !== "object" || !("state" in output) || output.state !== "committed"
    || !("operationId" in output) || output.operationId !== write.operationId
    || !("inputHash" in output) || output.inputHash !== write.inputHash || !("receipt" in output)
    || typeof output.receipt !== "string" || !output.receipt.trim() || output.receipt.length > 256) return;
  return output.receipt;
}

function fixedWorkerAgent(command: StartWorkflowRunCommand, node: BuiltinWorkflowNode<"agent">) {
  const version = command.agentDependencies?.find(item => item.id === node.config.agentVersionId && item.agentProfileId === node.config.agentProfileId);
  return Boolean(version?.modelId && !version.toolPolicy.allowedToolIds.length && !version.skillPolicy.bindings.length);
}

function savedWorkerDraft(command: StartWorkflowRunCommand) {
  return command.mode === "draft" && isWorkflowDraft(command.workflow) && !command.targetNodeId
    && command.evaluationToolFixtures === undefined && command.evaluationFollowUps === undefined
    && !command.workflowDependencies?.length && !command.approvalPolicyIds?.length ? command.workflow : undefined;
}

/** 无外部写入的本地草稿可使用租约。 */
export function isLeasableWorkflow(command: StartWorkflowRunCommand): boolean {
  const workflow = savedWorkerDraft(command);
  return Boolean(workflow?.nodes.length && workflow.nodes.every(node => {
    if (node.kind !== "builtin") return false;
    return node.type === "agent" ? fixedWorkerAgent(command, node) : ["start", "end", "template", "variable", "condition"].includes(node.type);
  }));
}

/** 只为无分支串行 Agent 流程复用输出，且所有输入须来自不可变任务或已完成节点。 */
export function workflowWorkerCheckpointNodes(command: StartWorkflowRunCommand, archiveToolId?: string): BuiltinWorkflowNode<"agent">[] {
  const workflow = savedWorkerDraft(command);
  if (!workflow) return [];
  const { nodes, edges } = workflow;
  if (archiveToolId && nodes.length !== 4) return [];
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
    if (node.execution?.onError && node.execution.onError !== "fail") return [];
    if (archiveToolId && index === 1) {
      if (node.type !== "tool" || node.config.toolId !== archiveToolId || node.config.credential) return [];
      const { content } = node.config.arguments;
      if (Object.keys(node.config.arguments).length !== 1 || !content
        || (content.kind === "literal" ? typeof content.value !== "string" : !fromStableInput(content.ref))) return [];
    } else {
      if (node.type !== "agent" || !fixedWorkerAgent(command, node)) return [];
      if (!Object.values(node.config.inputBindings).every(binding => binding.kind === "literal" || fromStableInput(binding.ref))) return [];
      agents.push(node);
    }
    prefix.add(node.id);
    previous = node.id;
  }
  return [];
}
