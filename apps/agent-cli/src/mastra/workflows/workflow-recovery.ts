import { stableSerialize, type WorkflowIRAgentNode, type WorkflowRunRecovery, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { randomUUID } from "node:crypto";
import type { StoredMastraWorkflowRun } from "../storage/workflow-run-repository.js";
import { WORKFLOW_MODEL_FAILURE_CONTROL, workflowModelRetryReason } from "../models/provider-failure.js";
import type { CompiledMastraWorkflow } from "./compiler-adapter.js";

/** 仅由 Runtime 通过原生恢复的 RequestContext 注入。 */
export const WORKFLOW_RECOVERY_ATTEMPT = "orbit.workflow.recovery.attempt";
export type WorkflowRecoveryAttempt = NonNullable<StoredMastraWorkflowRun["recoveryClaim"]>;
type ModelRetry = Omit<Extract<WorkflowRunRecovery, { kind: "model-retry" }>, "id">;
export type WorkflowRecoveryCheckpoint = { nodeId: string } & ({ kind?: "failed-step" } | ModelRetry);

/** 验证恢复仍使用原模型和 Agent 版本，且该角色没有外部执行能力。 */
export function isRecoverableAgent(record: StoredMastraWorkflowRun, node: WorkflowIRAgentNode): boolean {
  const version = record.agentDependencies?.find(version => version.agentProfileId === node.config.agentProfileId && version.id === node.config.agentVersionId);
  return Boolean(version?.modelId && version.contentHash === node.childRun.contentHash && !version.toolPolicy.allowedToolIds.length && !version.skillPolicy.bindings.length);
}

function recoverableSerialSteps(record: StoredMastraWorkflowRun) {
  if (record.tenant || record.snapshot.mode === "node-test" || !record.ownerId || Object.keys(record.pendingToolWrites ?? {}).length) return;
  const { nodes, edges, topology } = record.ir;
  const order = topology.orderedNodeIds;
  if (order.length !== nodes.length || edges.length !== nodes.length - 1 || !edges.every(edge => (
    order[order.indexOf(edge.sourceNodeId) + 1] === edge.targetNodeId
  )) || new Set(edges.map(edge => edge.sourceNodeId)).size !== edges.length) return;
  const tools = new Set<string>();
  for (const node of nodes) {
    if (node.kind === "agent") {
      if (!isRecoverableAgent(record, node)) return;
    } else if (node.kind === "executable" && node.type === "tool") {
      if (!node.disabled) tools.add(node.id);
    } else if (node.kind !== "executable" || !["start", "end", "template", "variable"].includes(node.type)) return;
  }
  return { nodes, order, tools };
}

/** 只有无外部副作用、失败即停止的本地固定 Agent 串行流程启用模型故障控制。 */
export function controlsWorkflowModelFailure(record: StoredMastraWorkflowRun): boolean {
  const steps = recoverableSerialSteps(record);
  return Boolean(steps && !record.targetNodeId && !steps.tools.size && steps.nodes.some(node => node.kind === "agent" && !node.disabled)
    && steps.nodes.every(node => node.kind !== "agent" || node.execution.onError === "fail"));
}

/** 接管只自动恢复尚未重试的无副作用流程，失败和曾经派发工具的运行继续等待人工处理。 */
export function canAutoResumeInterruptedWorkflow(record: StoredMastraWorkflowRun, checkpoint: WorkflowRecoveryCheckpoint): boolean {
  return !checkpoint.kind && !record.recoveryClaim && !record.archiveWrite && !record.confirmedToolWrites?.length
    && controlsWorkflowModelFailure(record);
}

/** 核对原生串行检查点，所有 Tool 必须位于已确认的完成前缀。 */
export async function recoverableAgentCheckpoint(record: StoredMastraWorkflowRun, compiled: CompiledMastraWorkflow,
  observed: WorkflowRunSnapshot = record.snapshot): Promise<WorkflowRecoveryCheckpoint | undefined> {
  const serial = recoverableSerialSteps(record);
  if (!serial || compiled.runtimeWorkflowId !== record.runtimeWorkflowId) return;
  const { nodes, order, tools } = serial;
  const store = await compiled.workflow.mastra?.getStorage()?.getStore("workflows");
  const snapshot = await store?.loadWorkflowSnapshot({ workflowName: record.runtimeWorkflowId, runId: record.nativeRunId });
  if (snapshot?.status !== "running" && snapshot?.status !== "failed") return;
  const failed = snapshot.status === "failed";
  const [nodeId, ...other] = failed ? order.filter(id => snapshot.context?.[id]?.status === "failed") : Object.keys(snapshot.activeStepsPath ?? {});
  if (!nodeId || other.length || !nodes.some(node => node.id === nodeId && node.kind === "agent" && !node.disabled)) return;
  const initial = snapshot.context?.input;
  if (!initial || typeof initial !== "object" || !("productRunId" in initial) || initial.productRunId !== record.snapshot.id
    || !("nativeRunId" in initial) || initial.nativeRunId !== record.nativeRunId
    || ("workflowVersionId" in initial ? initial.workflowVersionId : undefined) !== record.snapshot.versionId
    || !("workflowInputs" in initial) || stableSerialize(initial.workflowInputs) !== stableSerialize(record.snapshot.inputs)) return;
  const context = "requestContext" in initial ? initial.requestContext : undefined;
  if (!context || typeof context !== "object" || "__evaluationToolFixtures" in context || !("ownerId" in context) || context.ownerId !== record.ownerId
    || !("__workflowAgentVersions" in context) || stableSerialize(context.__workflowAgentVersions) !== stableSerialize(record.agentDependencies)) return;
  const index = order.indexOf(nodeId);
  const prefix = order.slice(0, index);
  const path = snapshot.activeStepsPath?.[nodeId];
  if (index < 1 || prefix.some(id => snapshot.context[id]?.status !== "success")) return;
  if (!failed && (path?.length !== 1 || path[0] !== index || snapshot.activePaths?.[0] !== index)) return;
  if (failed && order.slice(index + 1).some(id => snapshot.context[id]?.status === "success")) return;
  const confirmed = new Set(record.confirmedToolWrites);
  if ([...tools].some(id => !prefix.includes(id) || !confirmed.has(id)) || [...confirmed].some(id => !tools.has(id))) return;
  if (tools.size) {
    const prior = snapshot.context[order[index - 1]!];
    const frame = prior && "output" in prior ? prior.output : undefined;
    if (!frame || typeof frame !== "object" || !("productRunId" in frame) || frame.productRunId !== record.snapshot.id
      || !("nativeRunId" in frame) || frame.nativeRunId !== record.nativeRunId
      || !("nodeOutputs" in frame) || !frame.nodeOutputs || typeof frame.nodeOutputs !== "object") return;
    const outputs = frame.nodeOutputs;
    if ([...tools].some(id => !Object.hasOwn(outputs, id))) return;
  }
  if (!failed) return { nodeId };
  if (tools.size) return { nodeId, kind: "failed-step" };
  if (!(WORKFLOW_MODEL_FAILURE_CONTROL in context) || context[WORKFLOW_MODEL_FAILURE_CONTROL] !== true || !controlsWorkflowModelFailure(record)) return;
  const error = observed.nodeRuns[nodeId]?.error;
  const reason = workflowModelRetryReason(error?.code);
  if (!reason) return;
  const retryAt = error?.details?.retryAt;
  return { nodeId, kind: "model-retry", reason, ...(typeof retryAt === "number" && Number.isFinite(retryAt) ? { retryAt } : {}) };
}

/** 失败步骤保留原执行记录，原运行等待用户确认下一次尝试。 */
export function awaitingWorkflowRecovery(snapshot: WorkflowRunSnapshot, checkpoint: WorkflowRecoveryCheckpoint): WorkflowRunSnapshot {
  const { nodeId, ...recovery } = checkpoint;
  const reason = checkpoint.kind === "model-retry" ? (checkpoint.reason === "rate-limited" ? "模型供应商暂时限流。" : "模型供应商暂时不可用。")
    : checkpoint.kind === "failed-step" ? "工具写入已确认，可从失败步骤继续。" : "执行进程已退出，可从保存的检查点继续。";
  return { ...snapshot, status: "waiting", finishedAt: undefined, error: undefined, waiting: {
    nodeId, reason, recovery: { id: randomUUID(), ...recovery },
  } };
}
