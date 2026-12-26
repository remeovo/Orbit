import { expect, it } from "vitest";
import { parseBuilderWorkflowDesign, previewBuilderWorkflowDesign } from "@orbit/runtime-contracts";
import { getBuiltinNodeDefinition } from "@orbit/workflow-core";
import { builderWorkflowToolSchema } from "../../../../src/mastra/builder/builder-workflow-schema.js";
import { builderWorkflowFixture } from "../../../fixtures/builder-workflow-design.js";
it("流程设计不能注入执行节点、密钥/环境引用、角色授权或伪造版本来源", () => {
  const base = builderWorkflowFixture();
  const malicious = [
    { ...base, roles: [{ ...base.roles[0], agentVersionId: "fake", plan: base.roles[0]!.plan }] },
    { ...base, roles: [{ ...base.roles[0], plan: { ...base.roles[0]!.plan, allowedToolIds: ["bash"] } }] },
    { ...base, roles: [{ ...base.roles[0], plan: { ...base.roles[0]!.plan, apiKey: "credential-secret" } }] },
    { ...base, roles: [base.roles[0], base.roles[0]] },
    { ...base, draft: { ...base.draft, nodes: base.draft.nodes.map(node => node.type === "agent" ? { ...node, type: "code", config: { language: "javascript", source: "process.env", inputs: {} } } : node) } },
    ...["environment", "secret", "system"].map(scope => ({ ...base, draft: { ...base.draft, nodes: base.draft.nodes.map(node => node.kind === "builtin" && node.type === "agent" ? { ...node, config: { ...node.config, inputBindings: { secret: { kind: "variable", ref: { scope, key: "API_KEY", credentialId: "private" } } } } } : node) } })),
    { ...base, draft: { ...base.draft, nodes: base.draft.nodes.map(node => node.kind === "builtin" && node.type === "agent" ? { ...node, config: { ...node.config, agentProfileId: "other-user" } } : node) } },
    { ...base, draft: { ...base.draft, apiKey: "secret" } },
  ];
  for (const item of malicious) expect(() => parseBuilderWorkflowDesign(item)).toThrow();
  expect(parseBuilderWorkflowDesign(base)).toEqual(base);
});
it("流程结束必须声明真实输出来源，不能使用未识别字段伪装产物映射", () => {
  const base = builderWorkflowFixture();
  const broken = structuredClone(base);
  const end = broken.draft.nodes.find(node => node.kind === "builtin" && node.type === "end")!;
  if (end.kind !== "builtin" || end.type !== "end") throw new Error("missing end");
  end.config = { outputs: [{ id: "result", name: "结果", value: undefined, source: { scope: "node-output", nodeId: "review", portId: "result" } }] } as typeof end.config;
  expect(previewBuilderWorkflowDesign(broken).ok).toBe(false);
  expect(previewBuilderWorkflowDesign(base).ok).toBe(true);
});

it("允许本地人工审批方案，继续使用正式图校验拒绝未知审批策略", () => {
  const design = builderWorkflowFixture();
  const approval = getBuiltinNodeDefinition("human-approval");
  const config = approval.createDefaultConfig();
  design.draft.nodes.push({ id: "confirm", type: "human-approval", kind: "builtin", version: approval.version,
    label: "人工复核", position: { x: 0, y: 400 }, config, ports: approval.createPorts(config) });
  design.draft.edges = design.draft.edges.filter(edge => edge.target.nodeId !== "end");
  design.draft.edges.push(
    { id: "review-confirm", source: { nodeId: "review", portId: "result" }, target: { nodeId: "confirm", portId: "in" }, status: "valid" },
    { id: "confirm-end", source: { nodeId: "confirm", portId: "approved" }, target: { nodeId: "end", portId: "in" }, status: "valid" },
  );
  const candidate = builderWorkflowToolSchema.parse({ design }).design;
  expect(previewBuilderWorkflowDesign(parseBuilderWorkflowDesign(candidate))).toMatchObject({ ok: true });
  config.policyId = "organization-policy";
  expect(previewBuilderWorkflowDesign(parseBuilderWorkflowDesign(design))).toMatchObject({ ok: false, diagnostics: expect.arrayContaining([
    expect.objectContaining({ code: "approval.policy-missing" }),
  ]) });
});
