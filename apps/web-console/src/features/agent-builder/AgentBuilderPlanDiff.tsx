import { builderPlanDiff, type AgentBuilderPlan } from "@orbit/runtime-contracts";

export const builderFieldLabels = { name: "名称", description: "说明", systemPrompt: "职责提示词", preferences: "行为偏好", modelId: "运行模型", skillIds: "绑定技能" };
/** 共享的字段差异展示，用于未保存草稿、历史记录和撤销预览。 */
export function AgentBuilderPlanDiff({ before, after, beforeLabel = "修改前", afterLabel = "修改后" }: { before: AgentBuilderPlan; after: AgentBuilderPlan; beforeLabel?: string; afterLabel?: string }) {
  const fields = builderPlanDiff(before, after);
  return <div className="ab-plan-diff">{fields.length ? fields.map(field => <details key={field}><summary>{builderFieldLabels[field]}</summary><strong>{beforeLabel}</strong><pre>{Array.isArray(before[field]) ? before[field].join("、") || "未配置" : before[field] || "未配置"}</pre><strong>{afterLabel}</strong><pre>{Array.isArray(after[field]) ? after[field].join("、") || "未配置" : after[field] || "未配置"}</pre></details>) : <p>字段没有变化。</p>}</div>;
}
