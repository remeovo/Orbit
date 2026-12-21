import { BUILDER_PLAN_FIELDS, parseBuilderPlanSources, type AgentBuilderPlan, type AgentBuilderOperation, type BuilderPlanSources } from "@orbit/runtime-contracts";

/** 人工保存只标记值实际变化的字段；不把一次保存当成确认整个方案。 */
export function manualPlanSources(before: AgentBuilderPlan, after: AgentBuilderPlan, previous: BuilderPlanSources | undefined, revision: number, at: number) {
  const sources = previous ? parseBuilderPlanSources(previous) : {};
  for (const field of BUILDER_PLAN_FIELDS) if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) sources[field] = { kind: "manual", revision, at };
  return sources;
}

/** 不信任模型自述：引用必须属于当前回合的真实用户消息，不能引用 AI 或其他会话。 */
export function validateOperationRequirements(operation: AgentBuilderOperation, turnId: string, message: string) {
  for (const requirement of operation.requirements ?? []) {
    if (requirement.messageId !== turnId || !message.includes(requirement.quote)) throw new Error("方案引用缺少本轮用户原文依据。");
  }
}

/** 按最终差异更新来源；同字段多次调用以最后一次为准，回退原值则保留原来源。 */
export function aiPlanSources(before: AgentBuilderPlan, after: AgentBuilderPlan, previous: BuilderPlanSources | undefined, operations: AgentBuilderOperation[], input: { turnId: string; message: string; revision: number; at: number }) {
  const sources = previous ? parseBuilderPlanSources(previous) : {};
  for (const operation of operations) validateOperationRequirements(operation, input.turnId, input.message);
  for (const field of BUILDER_PLAN_FIELDS) {
    if (JSON.stringify(before[field]) === JSON.stringify(after[field])) continue;
    const operation = [...operations].reverse().find(operation => operation.tool === "update_agent_plan" && operation.status === "succeeded" && operation.fields.includes(field));
    const requirement = operation?.requirements?.find(item => item.field === field);
    sources[field] = { kind: "ai", revision: input.revision, at: input.at, turnId: input.turnId,
      ...(operation?.call ? { callId: operation.call.callId } : {}),
      ...(requirement ? { requirement: { messageId: requirement.messageId, quote: requirement.quote } } : {}),
    };
  }
  return sources;
}
