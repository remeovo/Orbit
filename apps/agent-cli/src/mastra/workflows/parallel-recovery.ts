import { randomUUID } from "node:crypto";
import { stableSerialize, workflowNodeInstanceKey, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import type { StoredMastraWorkflowRun } from "../storage/workflow-run-repository.js";
import type { CompiledMastraWorkflow } from "./compiler-adapter.js";
import { MASTRA_WORKFLOW_FRAME_SCHEMA } from "./frame.js";
import { prepareParallelBranchDescriptors } from "./parallel-steps.js";
import type { ParallelRecoveryPlan } from "./parallel-recovery-context.js";
import { isRecoverableAgent } from "./workflow-recovery.js";

/** 读取原生已保存的 Parallel/Merge，限单层 collect、每支一个固定 Agent，尾部直接交付结果。 */
export async function recoverableParallelBranches(record: StoredMastraWorkflowRun, compiled: CompiledMastraWorkflow, run: WorkflowRunSnapshot) {
  if (record.tenant || record.snapshot.mode === "node-test" || !record.ownerId || compiled.runtimeWorkflowId !== record.runtimeWorkflowId) return;
  const { nodes, topology } = record.ir;
  const parallel = nodes.find(node => node.kind === "parallel");
  const start = nodes.find(node => node.type === "start");
  const end = nodes.find(node => node.type === "end");
  if (!parallel || !start || !end || start.disabled || end.disabled || parallel.disabled || parallel.config.failurePolicy !== "collect"
    || parallel.merge.allowMissing || nodes.length !== parallel.branches.length + 4
    || topology.entryNodeIds.length !== 1 || topology.entryNodeIds[0] !== start.id
    || topology.terminalNodeIds.length !== 1 || topology.terminalNodeIds[0] !== end.id
    || topology.dependencies[parallel.id]?.length !== 1 || topology.dependencies[parallel.id]?.[0] !== start.id
    || topology.dependencies[end.id]?.length !== 1 || topology.dependencies[end.id]?.[0] !== parallel.merge.nodeId) return;
  const store = await compiled.workflow.mastra?.getStorage()?.getStore("workflows");
  const native = await store?.loadWorkflowSnapshot({ workflowName: record.runtimeWorkflowId, runId: record.nativeRunId });
  if (native?.status !== "success") return;
  const container = native.context[`${parallel.id}-container`];
  if (container?.status !== "success") return;
  const input = MASTRA_WORKFLOW_FRAME_SCHEMA.safeParse(native.context.input);
  const merged = MASTRA_WORKFLOW_FRAME_SCHEMA.safeParse(container.output);
  if (!input.success || !merged.success) return;
  const initial = input.data;
  const frame = merged.data;
  if ([initial, frame].some(value => value.productRunId !== run.id || value.nativeRunId !== record.nativeRunId
    || value.workflowVersionId !== run.versionId || value.requestContext.ownerId !== record.ownerId
    || stableSerialize(value.workflowInputs) !== stableSerialize(run.inputs)
    || stableSerialize(value.requestContext.__workflowAgentVersions) !== stableSerialize(record.agentDependencies))) return;
  const summaries = frame.nodeOutputs[parallel.id]?.branches;
  if (!Array.isArray(summaries) || summaries.length !== parallel.branches.length) return;
  const attempts: ParallelRecoveryPlan["attempts"] = Object.create(null);
  const retained: ParallelRecoveryPlan["retained"] = Object.create(null);
  const descriptors = prepareParallelBranchDescriptors(parallel, initial);
  const failedBranchIds: string[] = [];
  for (const [index, descriptor] of descriptors.entries()) {
    const branch = parallel.branches.find(item => item.id === descriptor.branchId);
    const agent = branch?.graph.nodes[0];
    if (branch?.graph.nodes.length !== 1 || agent?.kind !== "agent" || agent.disabled || agent.execution.onError !== "fail"
      || !isRecoverableAgent(record, agent) || topology.dependencies[agent.id]?.length !== 1 || topology.dependencies[agent.id]?.[0] !== parallel.id) return;
    const summary = summaries[index];
    if (summary?.branchId !== branch.id) return;
    const instance = run.nodeInstances?.[workflowNodeInstanceKey(agent.id, descriptor.instanceId)];
    if (!instance || instance.containerId !== parallel.id || instance.status !== summary.status || instance.attempt < 1) return;
    if (summary.status === "failed") {
      failedBranchIds.push(branch.id);
      attempts[agent.id] = instance.attempt + 1;
    } else if (summary.status === "succeeded") {
      const outputs = frame.nodeOutputs[agent.id];
      const identity = frame.nodeEventIdentities[agent.id];
      if (!outputs || !identity || identity.instanceId !== descriptor.instanceId || stableSerialize(outputs) !== stableSerialize(summary.output)) return;
      retained[branch.id] = { nodeId: agent.id, outputs, identity };
    } else return;
  }
  if (failedBranchIds.length === 0 || failedBranchIds.length === parallel.branches.length) return;
  return { nativeStep: `${parallel.id}-container`, failedBranchIds, plan: { runId: run.id, nodeId: parallel.id, attempts, retained } satisfies ParallelRecoveryPlan };
}

/** 把已汇总的部分结果保留在等待态，用户确认后再发起分支尝试。 */
export function awaitingParallelRecovery(run: WorkflowRunSnapshot, checkpoint: NonNullable<Awaited<ReturnType<typeof recoverableParallelBranches>>>): WorkflowRunSnapshot {
  return { ...run, status: "waiting", finishedAt: undefined, waiting: {
    nodeId: checkpoint.plan.nodeId,
    reason: "部分并行分支失败，可保留已有结果并重试失败分支。",
    recovery: { id: randomUUID(), kind: "failed-branches", branchIds: checkpoint.failedBranchIds },
  } };
}
