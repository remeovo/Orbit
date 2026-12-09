import { expect, it } from "vitest";
import { builderPlanDiff, mergeBuilderPlans, builderUndoTarget, type AgentBuilderPlan, type BuilderPlanChange } from "../../src/index.js";
const base: AgentBuilderPlan = { name: "翻译", description: "", systemPrompt: "翻译英文", preferences: "简洁", modelId: "qa", skillIds: [] };
it("三方合并保留互不冲突的字段，同字段不同改动必须显式选择", () => {
  const local = { ...base, name: "本地名称", preferences: "正式", skillIds: ["term"] };
  const remote = { ...base, name: "远端名称", description: "新说明", skillIds: ["grammar"] };
  const pending = mergeBuilderPlans(base, local, remote);
  expect(pending.conflicts).toEqual(["name", "skillIds"]);
  expect(pending.plan).toMatchObject({ preferences: "正式", description: "新说明" });
  const resolved = mergeBuilderPlans(base, local, remote, { name: "local", skillIds: "latest" });
  expect(resolved.conflicts).toEqual([]); expect(resolved.plan).toMatchObject({ name: "本地名称", skillIds: ["grammar"], preferences: "正式", description: "新说明" });
  expect(base.name).toBe("翻译"); expect(local.name).toBe("本地名称");
  expect(mergeBuilderPlans(base, local, local).conflicts).toEqual([]);
});
it("撤销只针对最新未撤销的真实修改；不把撤销记录当成重做", () => {
  const change: BuilderPlanChange = { id: "plan-r1", kind: "manual", revision: 1, at: 1, before: base, after: { ...base, name: "新名称" } };
  expect(builderUndoTarget([change])?.id).toBe(change.id);
  const undo: BuilderPlanChange = { id: "plan-r2", kind: "undo", revision: 2, at: 2, before: change.after, after: base, revertedChangeId: change.id };
  expect(builderUndoTarget([change, undo])).toBeUndefined();
  expect(builderPlanDiff(base, base)).toEqual([]); expect(builderPlanDiff(base, change.after)).toEqual(["name"]);
});
