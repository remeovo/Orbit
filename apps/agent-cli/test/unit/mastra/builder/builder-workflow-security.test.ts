import { expect, it } from "vitest";
import { parseBuilderWorkflowDesign } from "@orbit/runtime-contracts";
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
it("流程结束必须声明真实输出来源，不能使用未识别字段伪装产物映射", async () => {
  const { previewBuilderWorkflowDesign } = await import("@orbit/runtime-contracts");
  const base = builderWorkflowFixture();
  const broken = structuredClone(base);
  const end = broken.draft.nodes.find(node => node.kind === "builtin" && node.type === "end")!;
  if (end.kind !== "builtin" || end.type !== "end") throw new Error("missing end");
  end.config = { outputs: [{ id: "result", name: "结果", value: undefined, source: { scope: "node-output", nodeId: "review", portId: "result" } }] } as typeof end.config;
  expect(previewBuilderWorkflowDesign(broken).ok).toBe(false);
  expect(previewBuilderWorkflowDesign(base).ok).toBe(true);
});
