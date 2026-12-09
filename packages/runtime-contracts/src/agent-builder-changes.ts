import type { AgentBuilderPlan } from "./agent-builder.js";
import { BUILDER_PLAN_FIELDS, type BuilderPlanField, type BuilderPlanSources } from "./agent-builder-sources.js";

/** 产品层已提交的方案修改；撤销另记一条记录，原记录和对话保持不变。 */
export type BuilderPlanChange = {
  id: string; revision: number; at: number;
  kind: "manual" | "ai" | "undo";
  before: AgentBuilderPlan; after: AgentBuilderPlan;
  sourcesBefore?: BuilderPlanSources; sourcesAfter?: BuilderPlanSources;
  turnId?: string; revertedChangeId?: string;
};
/** 同一字段双方改成不同值时的显式选择。技能集合作为一个字段整体处理。 */
export type BuilderMergeChoices = Partial<Record<BuilderPlanField, "local" | "latest">>;

/** 用方案字段比较，不让对象属性顺序造成虚假差异。 */
export function builderPlanDiff(before: AgentBuilderPlan, after: AgentBuilderPlan) {
  return BUILDER_PLAN_FIELDS.filter(field => JSON.stringify(before[field]) !== JSON.stringify(after[field]));
}

/** 三方合并只保留已知本地改动；未决冲突不允许直接保存。 */
export function mergeBuilderPlans(base: AgentBuilderPlan, local: AgentBuilderPlan, latest: AgentBuilderPlan, choices: BuilderMergeChoices = {}) {
  const plan = structuredClone(latest);
  const localFields = builderPlanDiff(base, local);
  const remoteFields = builderPlanDiff(base, latest);
  const conflicts: BuilderPlanField[] = [];
  for (const field of localFields) {
    if (remoteFields.includes(field) && JSON.stringify(local[field]) !== JSON.stringify(latest[field])) {
      if (!choices[field]) conflicts.push(field);
      if (choices[field] !== "local") continue;
    }
    Object.assign(plan, { [field]: structuredClone(local[field]) });
  }
  return { plan, conflicts };
}

/** 仅撤销最新未撤销的修改，不将 undo 当成 redo。旧会话没有记录就不猜测。 */
export function builderUndoTarget(changes: BuilderPlanChange[] = []) {
  const reverted = new Set(changes.flatMap(change => change.kind === "undo" && change.revertedChangeId ? [change.revertedChangeId] : []));
  return [...changes].reverse().find(change => change.kind !== "undo" && !reverted.has(change.id));
}
