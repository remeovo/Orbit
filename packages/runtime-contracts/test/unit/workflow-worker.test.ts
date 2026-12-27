import { builtinNodeRegistry, type AgentVersion, type WorkflowDraft } from "@orbit/workflow-core";
import { expect, it } from "vitest";
import { isLeasableWorkflow } from "../../src/workflow-worker.js";

it("只允许固定版本、固定模型且无工具和 Skill 的 Agent 草稿进入租约队列", () => {
  const agent = builtinNodeRegistry.get("agent")!;
  const version: AgentVersion = { id: "v1", agentProfileId: "reviewer", version: 1, name: "合同审查", description: "",
    contentHash: "fixture", instructions: [], modelId: "review-model", toolPolicy: { allowedToolIds: [] }, skillPolicy: { bindings: [] },
    outputSchema: agent.createDefaultConfig().outputSchema, createdBy: "local", releaseNotes: "", createdAt: 1 };
  const config = { ...agent.createDefaultConfig(), agentProfileId: version.agentProfileId, agentVersionId: version.id };
  const workflow: WorkflowDraft = { id: "contract", schemaVersion: 2, name: "合同审查", summary: "", revision: 1, createdAt: 1, updatedAt: 1,
    nodes: [{ kind: "builtin", type: "agent", id: "review", label: "审查", version: agent.version, config,
      ports: agent.createPorts(config), position: { x: 0, y: 0 } }], edges: [] };
  const command = { workflow, mode: "draft" as const, agentDependencies: [version] };
  expect(isLeasableWorkflow(command)).toBe(true);
  expect(isLeasableWorkflow({ ...command, mode: "node-test", targetNodeId: "review" })).toBe(false);
  expect(isLeasableWorkflow({ ...command, approvalPolicyIds: ["approval"] })).toBe(false);
  expect(isLeasableWorkflow({ ...command, agentDependencies: [] })).toBe(false);
  for (const dependency of [
    { ...version, modelId: undefined },
    { ...version, agentProfileId: "unrelated" },
    { ...version, toolPolicy: { allowedToolIds: ["write_file"] } },
    { ...version, skillPolicy: { bindings: [{ skillId: "review-skill", version: "1", sourceType: "custom", registrySource: "local" }] } } satisfies AgentVersion,
  ]) expect(isLeasableWorkflow({ ...command, agentDependencies: [dependency] })).toBe(false);

  const tool = builtinNodeRegistry.get("tool")!;
  const toolConfig = { ...tool.createDefaultConfig(), toolId: "write_file" };
  expect(isLeasableWorkflow({ ...command, workflow: { ...workflow, nodes: [...workflow.nodes,
    { kind: "builtin", type: "tool", id: "archive", label: "归档", version: tool.version, config: toolConfig,
      ports: tool.createPorts(toolConfig), position: { x: 0, y: 100 } },
  ] } })).toBe(false);
});
