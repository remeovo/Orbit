import { DEFAULT_AGENT_CONFIGURATION, LOCAL_MANUAL_APPROVAL_POLICY_ID, validateWorkflowDraft, type AgentVersion, type WorkflowNode } from "@orbit/workflow-core";
import type { BuilderAgentReference, BuilderWorkflowDesign } from "./builder-workflow-design.js";
/** 在创建任何卡片前，用临时角色快照复用正式图校验；不会发布或执行临时版本。 */
export function previewBuilderWorkflowDesign(design: BuilderWorkflowDesign, references: BuilderAgentReference[] = []) {
  const versions = new Map<string, AgentVersion>();
  for (const role of design.roles) {
    const existing = references.find(reference => reference.agentVersionId === role.agentVersionId);
    const id = role.agentVersionId ?? `candidate:${role.id}`;
    versions.set(role.id, { id, agentProfileId: existing?.agentProfileId ?? `role:${role.id}`, name: existing?.name ?? role.plan?.name ?? role.id, description: role.purpose, version: existing?.version ?? 1, contentHash: existing?.contentHash ?? "0".repeat(64), createdAt: 0, createdBy: "design-preview", releaseNotes: "仅用于图校验", instructions: [role.plan?.systemPrompt ?? role.purpose], modelId: role.plan?.modelId, toolPolicy: { allowedToolIds: [] }, skillPolicy: { bindings: [] }, outputSchema: existing?.outputSchema ?? DEFAULT_AGENT_CONFIGURATION.outputSchema });
  }
  const nodes = design.draft.nodes.map((node): WorkflowNode => {
    if (node.kind !== "builtin" || node.type !== "agent") return node;
    const version = versions.get(node.config.agentProfileId.slice(5));
    if (!version) return node;
    return { ...node, config: { ...node.config, agentProfileId: version.agentProfileId, agentVersionId: version.id, outputSchema: version.outputSchema } };
  });
  const result = validateWorkflowDraft({ ...design.draft, nodes }, {
    agentVersions: { resolvePublishedVersion: (profileId, versionId) => [...versions.values()].find(version => version.agentProfileId === profileId && version.id === versionId) },
    approvalPolicies: { hasPolicy: id => id === LOCAL_MANUAL_APPROVAL_POLICY_ID },
  });
  // 助手生成的产物必须显式映射，不能依赖隐式输入或忽略模型猜测的 source 字段。
  for (const node of nodes) {
    if (node.kind !== "builtin" || node.type !== "end") continue;
    const outputs = node.config.outputs;
    if (outputs.length && outputs.every(output => output.value && (
      output.value.scope === "workflow-input" ? Boolean(output.value.inputId)
        : output.value.scope === "node-output" && Boolean(output.value.nodeId) && Boolean(output.value.portId)
    ))) continue;
    const message = `结束节点 ${node.id} 必须声明非空 outputs，每项使用 value:{scope:"node-output",nodeId,portId}（可带 path）或 value:{scope:"workflow-input",inputId}；不能使用 source 或 binding 替代 value。`;
    result.diagnostics.push({ code: "builder.output-mapping-required", severity: "error", message, location: { kind: "field", nodeId: node.id, fieldPath: ["outputs"] } });
    result.errors.push(message);
    result.ok = false;
  }
  return result;
}
