import { builderPlanDiff, type AgentBuilderSession, type AgentBuilderPlan, type BuilderPlanSources, type BuilderPlanChange } from "@orbit/runtime-contracts";

/** 同一次产品提交中记录差异与来源快照；无值变化的保存不产生可撤销项。 */
export function recordBuilderPlanChange(session: AgentBuilderSession, plan: AgentBuilderPlan, sources: BuilderPlanSources | undefined, author: { kind: BuilderPlanChange["kind"]; turnId?: string; revertedChangeId?: string }) {
  if (!builderPlanDiff(session.plan, plan).length) return session.planChanges;
  const change: BuilderPlanChange = {
    id: `plan-r${session.revision + 1}`, revision: session.revision + 1, at: Date.now(), ...author,
    before: structuredClone(session.plan), after: structuredClone(plan),
    ...(session.planSources ? { sourcesBefore: structuredClone(session.planSources) } : {}),
    ...(sources ? { sourcesAfter: structuredClone(sources) } : {}),
  };
  return [...(session.planChanges ?? []), change];
}
