import { WorkspaceDisclosure } from "../../components/controls/WorkspaceDisclosure";
import type { AgentBuilderOperation, AgentBuilderPlan } from "@orbit/runtime-contracts";

const fieldLabels: Record<string, string> = { name: "名称", description: "说明", systemPrompt: "职责提示词", preferences: "行为偏好", modelId: "运行模型", skillIds: "绑定技能" };

/** 操作记录绑定到真实回合；新记录可对照前后方案，旧历史仍展示原有操作。 */
export function AgentBuilderOperations({ operations, before, after }: {
  operations: AgentBuilderOperation[]; before?: AgentBuilderPlan; after?: AgentBuilderPlan;
}) {
  if (!operations.length) return null;
  const changed = before && after ? (Object.keys(fieldLabels) as Array<keyof AgentBuilderPlan>).filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key])) : [];
  return <WorkspaceDisclosure label={<>本轮配置操作 · {operations.length} 项{changed.length ? ` · 修改 ${changed.length} 个字段` : ""}</>} className="ab-operations">
    {operations.map((operation, index) => <div key={index}><span>{operation.status === "succeeded" ? "✓" : "!"}</span><p>{operation.detail}{operation.fields.length ? <small>修改字段：{operation.fields.map(field => fieldLabels[field] ?? field).join("、")}</small> : null}</p></div>)}
    {changed.map(key => <WorkspaceDisclosure label={<>{fieldLabels[key]} · 修改前后</>} key={key}><strong>修改前</strong><pre>{Array.isArray(before![key]) ? before![key].join("、") || "未配置" : before![key] || "未配置"}</pre><strong>修改后</strong><pre>{Array.isArray(after![key]) ? after![key].join("、") || "未配置" : after![key] || "未配置"}</pre></WorkspaceDisclosure>)}
  </WorkspaceDisclosure>;
}
