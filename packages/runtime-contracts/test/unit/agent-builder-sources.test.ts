import { expect, it } from "vitest";
import { parseBuilderPlanSources, parseAgentBuilderOperation } from "../../src/index.js";
it("字段来源严格区分人工、已有配置与 AI，用户引用不能冒充人工确认", () => {
  const sources = { name: { kind: "manual", revision: 2, at: 10 }, preferences: { kind: "ai", revision: 3, at: 11, turnId: "t3", requirement: { messageId: "t3", quote: "简洁中文" } } };
  expect(parseBuilderPlanSources(sources)).toEqual(sources);
  for (const invalid of [{ apiKey: sources.name }, { name: { ...sources.name, confirmed: true } }, { name: { kind: "user-confirmed", revision: 1, at: 1 } }, { preferences: { ...sources.preferences, requirement: { messageId: "foreign", quote: "简洁中文" } } }]) expect(() => parseBuilderPlanSources(invalid)).toThrow();
});
it("只有实际修改工具的成功字段可以附引用，旧工具记录仍可读取", () => {
  const operation = { tool: "update_agent_plan", status: "succeeded", detail: "更新偏好", fields: ["preferences"] };
  const requirements = [{ field: "preferences", messageId: "t1", quote: "简洁中文" }];
  expect(parseAgentBuilderOperation({ ...operation, requirements }).requirements).toEqual(requirements);
  expect(parseAgentBuilderOperation(operation).requirements).toBeUndefined();
  for (const invalid of [{ ...operation, requirements: [...requirements, ...requirements] }, { ...operation, requirements: [{ ...requirements[0], field: "name" }] }, { ...operation, status: "failed", fields: [], requirements }, { ...operation, requirements: [{ ...requirements[0], confirmed: true }] }]) expect(() => parseAgentBuilderOperation(invalid)).toThrow();
});
