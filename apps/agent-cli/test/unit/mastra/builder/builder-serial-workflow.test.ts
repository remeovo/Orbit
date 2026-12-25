import { expect, it } from "vitest";
import type { BuilderAgentReference } from "@orbit/runtime-contracts";
import { expandSerialWorkflow, referencedWorkflowAgents, serialWorkflowSchema } from "../../../../src/mastra/builder/builder-serial-workflow.js";

const catalog: BuilderAgentReference[] = [
  { agentVersionId: "translate-fixed", agentProfileId: "translator", name: "翻译", description: "出货通知翻译", version: 1, outputSchema: { type: "object", properties: { text: { type: "string" } } }, contentHash: "" },
  { agentVersionId: "review-fixed", agentProfileId: "reviewer", name: "复核", description: "出货数量复核", version: 2, outputSchema: {}, contentHash: "" },
];
const design = serialWorkflowSchema.parse({ format: "serial", name: "出货复核", inputs: [{ id: "text", type: "string", required: true }], steps: [
  { id: "translate", agent: 1, bindings: [{ key: "text", from: "input.text" }] },
  { id: "review", agent: 2, bindings: [{ key: "original", from: "input.text" }, { key: "translated", from: "translate.result.text" }] },
], approval: [{ id: "text", label: "复核文本", from: "review.result.text" }], outputs: [{ id: "text", type: "string", from: "review.result.text" }] });

it("按用户首次提及的顺序解析真实固定版本，不匹配部分 ID", () => {
  expect(referencedWorkflowAgents("复用 review-fixed、translate-fixed，再用 review-fixed，忽略 translate-fixed-other。", catalog)).toEqual([catalog[1], catalog[0]]);
  expect(referencedWorkflowAgents("translate-fixed-other", catalog)).toEqual([]);
});

it("串行展开将审批的批准端口连接到结束节点", () => {
  const candidate = expandSerialWorkflow(design, catalog);
  expect(candidate.draft.edges).toHaveLength(4);
  expect(candidate.draft.edges.at(-1)).toMatchObject({ source: { nodeId: "approval", portId: "approved" }, target: { nodeId: "end" } });
  expect(candidate.roles.map(role => role.agentVersionId)).toEqual(["translate-fixed", "review-fixed"]);
  for (const from of ["step.review.result.text", "steps.review.result.text"]) {
    const withPrefix = expandSerialWorkflow({ ...design, outputs: [{ id: "text", type: "string", from }] }, catalog);
    expect(withPrefix.draft.nodes.at(-1)).toEqual(candidate.draft.nodes.at(-1));
  }
});

it("拒绝无效版本、重复步骤和未执行步骤的变量引用", () => {
  expect(() => expandSerialWorkflow(design, [catalog[0]!])).toThrow("固定版本序号 2");
  expect(() => expandSerialWorkflow({ ...design, steps: [...design.steps, design.steps[1]!] }, catalog)).toThrow("步骤 ID review 重复");
  expect(() => expandSerialWorkflow({ ...design, steps: [design.steps[0]!, { ...design.steps[1]!, agent: 1 }] }, catalog)).toThrow("固定版本序号 1 重复");
  expect(() => expandSerialWorkflow({ ...design, steps: [...design.steps].reverse() }, catalog)).toThrow("引用 translate.result.text");
  expect(() => expandSerialWorkflow({ ...design, outputs: [{ id: "text", type: "string", from: "input.unknown" }] }, catalog)).toThrow("引用 input.unknown");
});

it("在第一个步骤中接受已声明且没有上游来源的裸输入名", () => {
  const steps = [{ ...design.steps[0]!, bindings: [{ key: "text", from: "text" }] }, design.steps[1]!];
  const candidate = expandSerialWorkflow({ ...design, steps }, catalog);
  expect(candidate.draft.nodes[1]).toMatchObject({ config: { inputBindings: {
    text: { kind: "variable", ref: { scope: "workflow-input", inputId: "text" } },
  } } });
  expect(() => expandSerialWorkflow({ ...design, steps: [{ ...steps[0]!, bindings: [{ key: "text", from: "unknown" }] }, steps[1]!] }, catalog)).toThrow("引用 unknown");
});

it("要求有上游步骤的映射及交付字段明确写出来源", () => {
  const steps = [design.steps[0]!, { ...design.steps[1]!, bindings: [{ key: "original", from: "text" }] }];
  expect(() => expandSerialWorkflow({ ...design, steps }, catalog)).toThrow("引用 text");
  expect(() => expandSerialWorkflow({ ...design, approval: [{ id: "text", label: "复核文本", from: "text" }] }, catalog)).toThrow("引用 text");
  expect(() => expandSerialWorkflow({ ...design, outputs: [{ id: "text", type: "string", from: "text" }] }, catalog)).toThrow("引用 text");
});
