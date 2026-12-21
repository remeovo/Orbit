import { AgentBuilderFieldSource } from "./AgentBuilderFieldSource";
import type { BuilderPlanSources, AgentBuilderOperation, AgentBuilderPlan } from "@orbit/runtime-contracts";

const fieldLabels: Record<string, string> = { name: "名称", description: "说明", systemPrompt: "职责提示词", preferences: "行为偏好", modelId: "运行模型", skillIds: "绑定技能" };

/** 工具成功只代表候选更新；已提交方案的记录另行标识。 */
export function AgentBuilderOperations({ operations, before, after, committed = false, sources }: {
  sources?: BuilderPlanSources; committed?: boolean; operations: AgentBuilderOperation[]; before?: AgentBuilderPlan; after?: AgentBuilderPlan;
}) {
  if (!operations.length) return null;
  const changed = before && after ? (Object.keys(fieldLabels) as Array<keyof AgentBuilderPlan>).filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key])) : [];
  return <details className="ab-operations"><summary>{committed ? "已提交方案操作" : "候选方案操作"} · {operations.length} 项{changed.length ? ` · 修改 ${changed.length} 个字段` : ""}</summary>
    {operations.map((operation, index) => <div key={operation.call?.callId ?? index}>
      <span>{operation.status === "succeeded" ? "✓" : "!"}</span>
      <div><p>{operation.detail}</p>
        {operation.fields.length ? <small>修改字段：{operation.fields.map(field => fieldLabels[field] ?? field).join("、")}</small> : null}
        {operation.requirements?.map(requirement => <blockquote key={requirement.field}>用户原文 · {fieldLabels[requirement.field]}：{requirement.quote}</blockquote>)}
        {operation.call ? <><small>第 {operation.call.index} 次 · {operation.call.effect === "read" ? "读取" : "修改候选"} · {operation.call.durationMs} ms</small>
          <details><summary>调用关联</summary><small>回合 {operation.call.turnId}<br />调用 {operation.call.callId}</small></details></> : null}
        {operation.error ? <small>{operation.error.code} · {operation.error.message}</small> : null}
      </div>
    </div>)}
    {changed.map(key => <details key={key}><summary>{fieldLabels[key]} · 修改前后</summary>{sources ? <AgentBuilderFieldSource source={sources[key]} /> : null}<strong>修改前</strong><pre>{Array.isArray(before![key]) ? before![key].join("、") || "未配置" : before![key] || "未配置"}</pre><strong>修改后</strong><pre>{Array.isArray(after![key]) ? after![key].join("、") || "未配置" : after![key] || "未配置"}</pre></details>)}
  </details>;
}
