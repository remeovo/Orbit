import { stableSerialize } from "@orbit/workflow-core";
import type { StoredMastraWorkflowRun } from "../storage/workflow-run-repository.js";
import type { CompiledMastraWorkflow } from "./compiler-adapter.js";

/** 仅由 Runtime 通过原生 restart 的 RequestContext 注入。 */
export const WORKFLOW_RECOVERY_ATTEMPT = "orbit.workflow.recovery.attempt";
export type WorkflowRecoveryAttempt = NonNullable<StoredMastraWorkflowRun["recoveryClaim"]>;

/** 首版只允许固定 Agent 的无工具串行流程，恢复点限于一个活动 Agent。 */
export async function recoverableAgentNode(record: StoredMastraWorkflowRun, compiled: CompiledMastraWorkflow): Promise<string | undefined> {
  if (record.tenant || record.snapshot.mode === "node-test" || !record.ownerId || compiled.runtimeWorkflowId !== record.runtimeWorkflowId) return;
  const { nodes, edges, topology } = record.ir;
  const order = topology.orderedNodeIds;
  if (order.length !== nodes.length || edges.length !== nodes.length - 1 || !edges.every(edge => (
    order[order.indexOf(edge.sourceNodeId) + 1] === edge.targetNodeId
  )) || new Set(edges.map(edge => edge.sourceNodeId)).size !== edges.length) return;
  for (const node of nodes) {
    if (node.kind === "agent") {
      const version = record.agentDependencies?.find(version => version.agentProfileId === node.config.agentProfileId && version.id === node.config.agentVersionId);
      if (!version?.modelId || version.contentHash !== node.childRun.contentHash || version.toolPolicy.allowedToolIds.length || version.skillPolicy.bindings.length) return;
    } else if (node.kind !== "executable" || !["start", "end", "template", "variable"].includes(node.type)) return;
  }
  const store = await compiled.workflow.mastra?.getStorage()?.getStore("workflows");
  const snapshot = await store?.loadWorkflowSnapshot({ workflowName: record.runtimeWorkflowId, runId: record.nativeRunId });
  if (snapshot?.status !== "running") return;
  const [nodeId, ...other] = Object.keys(snapshot.activeStepsPath ?? {});
  if (!nodeId || other.length || !nodes.some(node => node.id === nodeId && node.kind === "agent" && !node.disabled)) return;
  const initial = snapshot.context?.input;
  if (!initial || typeof initial !== "object" || !("productRunId" in initial) || initial.productRunId !== record.snapshot.id
    || !("nativeRunId" in initial) || initial.nativeRunId !== record.nativeRunId
    || ("workflowVersionId" in initial ? initial.workflowVersionId : undefined) !== record.snapshot.versionId
    || !("workflowInputs" in initial) || stableSerialize(initial.workflowInputs) !== stableSerialize(record.snapshot.inputs)) return;
  const context = "requestContext" in initial ? initial.requestContext : undefined;
  if (!context || typeof context !== "object" || !("ownerId" in context) || context.ownerId !== record.ownerId
    || !("__workflowAgentVersions" in context) || stableSerialize(context.__workflowAgentVersions) !== stableSerialize(record.agentDependencies)) return;
  const index = order.indexOf(nodeId);
  const path = snapshot.activeStepsPath[nodeId];
  if (index < 1 || path?.length !== 1 || path[0] !== index || snapshot.activePaths?.[0] !== index
    || order.slice(0, index).some(id => snapshot.context[id]?.status !== "success")) return;
  return nodeId;
}
