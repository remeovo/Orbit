import { expect, it } from "vitest";
import { manualPlanSources, aiPlanSources, validateOperationRequirements } from "../../../src/agent-builder/builder-plan-sources.js";
import type { AgentBuilderPlan, AgentBuilderOperation } from "@orbit/runtime-contracts";
const plan: AgentBuilderPlan = { name: "翻译", description: "", systemPrompt: "翻译英文", preferences: "", modelId: "qa", skillIds: [] };
const prior = { name: { kind: "existing" as const, revision: 0, at: 1 } };
it("人工保存只改动实际变化字段，未修改或恢复原值不能洗掉来源", () => {
  expect(manualPlanSources(plan, { ...plan, preferences: "简洁" }, prior, 2, 20)).toEqual({ ...prior, preferences: { kind: "manual", revision: 2, at: 20 } });
  expect(manualPlanSources(plan, structuredClone(plan), prior, 2, 20)).toEqual(prior);
});
it("AI 引用只接受当前用户原文，最终字段使用最后一次实际修改的来源", () => {
  const cited: AgentBuilderOperation = { tool: "update_agent_plan", status: "succeeded", detail: "更新", fields: ["preferences"], requirements: [{ field: "preferences", messageId: "t1", quote: "简洁中文" }] };
  const result = aiPlanSources(plan, { ...plan, preferences: "简洁中文" }, prior, [cited], { turnId: "t1", message: "请使用简洁中文回答", revision: 1, at: 20 });
  expect(result.preferences).toMatchObject({ kind: "ai", turnId: "t1", requirement: { messageId: "t1", quote: "简洁中文" } });
  expect(result.name).toEqual(prior.name);
  const suggested = aiPlanSources(plan, { ...plan, preferences: "正式" }, prior, [cited, { ...cited, requirements: undefined }], { turnId: "t1", message: "请使用简洁中文回答", revision: 1, at: 20 });
  expect(suggested.preferences?.kind).toBe("ai"); expect(suggested.preferences).not.toHaveProperty("requirement");
  for (const requirement of [{ ...cited.requirements![0]!, quote: "不存在的确认" }, { ...cited.requirements![0]!, messageId: "other-session" }]) expect(() => validateOperationRequirements({ ...cited, requirements: [requirement] }, "t1", "请使用简洁中文回答")).toThrow();
});
