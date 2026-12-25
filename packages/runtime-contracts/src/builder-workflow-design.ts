import { isWorkflowDraft, refreshNodePorts, normalizeWorkflowDraft, assertWorkflowDefinitionBudget, type BuiltinNodeType, type WorkflowDraft } from "@orbit/workflow-core";
import { parseAgentBuilderPlan, type AgentBuilderPlan } from "./agent-builder.js";
/** 本地设计助手可读写的组件类型，供工具 schema、目录和产物校验共用。 */
export const BUILDER_WORKFLOW_NODE_TYPES = ["start", "end", "agent", "condition", "parallel", "merge", "variable", "template", "human-approval"] as const satisfies readonly BuiltinNodeType[];

/** 角色优先固定已有版本；新角色以配置草稿及独立测试输入补齐。 */
export type BuilderWorkflowRole = { id: string; purpose: string; agentVersionId?: string; plan?: AgentBuilderPlan; testInputs?: Record<string, unknown> };
/** 对话中的可编辑设计，不代表已创建或已发布工作流。Agent 节点以 role:<角色ID> 引用待解析角色。 */
export type BuilderWorkflowDesign = { roles: BuilderWorkflowRole[]; draft: WorkflowDraft; openQuestions: string[] };
/** 运行工具与 BFF 共用的结构校验，拒绝扩大角色权限或插入非设计字段。 */
export function parseBuilderWorkflowDesign(value: unknown): BuilderWorkflowDesign {
  if (!value || typeof value !== "object" || Array.isArray(value) || JSON.stringify(value).length > 150000) throw new Error("Workflow 设计为空或过长。");
  const d = value as Record<string, unknown>;
  if (Object.keys(d).some(key => !["roles", "draft", "openQuestions"].includes(key)) || !Array.isArray(d.roles) || d.roles.length < 1 || d.roles.length > 12 || !isWorkflowDraft(d.draft)
    || !Array.isArray(d.openQuestions) || d.openQuestions.length > 8 || d.openQuestions.some(item => typeof item !== "string" || item.length > 240)) throw new Error("Workflow 设计结构无效。");
  const roles = d.roles.map((value): BuilderWorkflowRole => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("角色配置无效。");
    const r = value as Record<string, unknown>;
    if (Object.keys(r).some(key => !["id", "purpose", "agentVersionId", "plan", "testInputs"].includes(key)) || typeof r.id !== "string" || !/^[a-zA-Z][\w-]{0,39}$/.test(r.id)
      || typeof r.purpose !== "string" || !r.purpose.trim() || r.purpose.length > 240 || (typeof r.agentVersionId === "string" && r.agentVersionId.length > 200)) throw new Error("角色身份无效。");
    if (Boolean(r.agentVersionId) === Boolean(r.plan)) throw new Error("角色必须选择已有版本或新 Agent 配置其中一种。");
    const plan = r.plan ? parseAgentBuilderPlan(r.plan) : undefined;
    if (plan && (!plan.name || !plan.systemPrompt || !plan.modelId)) throw new Error("新角色名称、职责和模型必填。");
    if (r.testInputs !== undefined && (!r.testInputs || typeof r.testInputs !== "object" || Array.isArray(r.testInputs) || JSON.stringify(r.testInputs).length > 8000)) throw new Error("角色测试输入无效。");
    if (plan && (!r.testInputs || !Object.keys(r.testInputs).length)) throw new Error("新角色需要非空的独立测试输入。");
    return { id: r.id, purpose: r.purpose, ...(r.agentVersionId ? { agentVersionId: String(r.agentVersionId) } : { plan, testInputs: r.testInputs as Record<string, unknown> }) };
  });
  if (new Set(roles.map(role => role.id)).size !== roles.length) throw new Error("角色 ID 不能重复。");
  assertWorkflowDefinitionBudget(d.draft);
  const pending: unknown[] = [d.draft];
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== "object") continue;
    for (const [key, item] of Object.entries(current)) {
      if (["__proto__", "constructor", "prototype", "credential", "credentials", "apiKey"].includes(key)) throw new Error("流程设计不能携带凭据或危险字段。");
      if (key === "scope" && ["environment", "secret", "system", "container-input", "loop"].includes(String(item))) throw new Error("流程只能引用公开输入和已执行步骤输出，不能读取环境、密钥或系统上下文。");
      if (typeof item === "object") pending.push(item);
    }
  }
  const draft = normalizeWorkflowDraft(d.draft);
  if (draft.nodes.length > 50 || draft.edges.length > 100 || draft.nodes.some(node => node.kind !== "builtin" || !BUILDER_WORKFLOW_NODE_TYPES.some(type => type === node.type))) throw new Error("搭建助手目前只开放开始、结束、Agent、条件、并行、聚合、变量、模板与人工审批节点。");
  draft.nodes = draft.nodes.map(node => refreshNodePorts(node));
  for (const node of draft.nodes) if (node.kind === "builtin" && node.type === "agent") {
    if (!roles.some(role => node.config.agentProfileId === `role:${role.id}`)) throw new Error("Agent 节点必须引用当前方案的角色。");
  }
  if (!draft.nodes.some(node => node.type === "agent")) throw new Error("Workflow 至少包含一个 Agent 步骤。");
  return { roles, draft, openQuestions: [...d.openQuestions] as string[] };
}
/** 角色的产品轨道，保存精确配置哈希，阻止变更后沿用旧试跑。 */
export type BuilderWorkflowRoleState = { roleId: string; agentId: string; planHash: string; runId?: string; versionId?: string };
/** 已有 Agent 目录只包含固定版本摘要，不传模型凭据。 */
export type BuilderAgentReference = { agentProfileId: string; agentVersionId: string; name: string; description: string; version: number; contentHash: string; outputSchema: Record<string, unknown> };
