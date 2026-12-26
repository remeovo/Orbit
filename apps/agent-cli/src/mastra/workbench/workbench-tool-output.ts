import type { WorkbenchToolCall } from "@orbit/runtime-contracts";

/** 写操作只回传执行摘要与可查询引用，完整配置通过显式读取工具取得，避免重复注入方案。 */
export function workbenchToolOutput(tool: WorkbenchToolCall["tool"], result: Record<string, unknown> | undefined, args?: WorkbenchToolCall["arguments"]) {
  if (!result) return result;
  const reply = typeof result.reply === "string" ? result.reply : undefined;
  const replyPreview = reply && reply.length > 480 ? { reply: reply.slice(0, 480), replyTruncated: true } : { reply };
  const plan = result.plan && typeof result.plan === "object" ? result.plan as Record<string, unknown> : undefined;
  const planSummary = plan ? { name: plan.name, description: plan.description, modelId: plan.modelId, skillIds: plan.skillIds } : undefined;
  if (["design_agent", "save_agent_design"].includes(tool)) {
    return { taskId: result.taskId, designSessionId: result.designSessionId, revision: result.revision, agentId: result.agentId, agentRevision: result.agentRevision,
      planSummary,
      ...replyPreview, executionUsage: result.executionUsage, detailTool: "get_agent_design" };
  }
  if (tool === "get_agent_design") {
    const { profile: _profile, plan: _plan, goal, question, ...receipt } = result;
    if (args?.includePlan === true) return { ...receipt, ...(plan ? { plan } : {}), ...(goal !== undefined ? { goal } : {}), ...(question !== undefined ? { question } : {}) };
    // 保存只需最新修订和引用。完整配置由方案面板或显式读取提供。
    return { ...receipt, planSummary, questionPreview: typeof question === "string" ? question.slice(0, 160) : undefined };
  }
  if (tool === "design_workflow" || tool === "get_workflow_design" && args?.roleId === undefined) {
    const { design, reply: _reply, executionUsage: _usage, ...identity } = result;
    if (!design || typeof design !== "object" || Array.isArray(design)) return { ...identity, design, ...replyPreview };
    // 主助手仅需要更新、确认和生成草稿所用的字段。完整设计和子 Agent 回复保留在产品记录。
    const { name, canSaveDraft, openQuestions, roles, outputs, diagnostics } = design as Record<string, unknown>;
    return { ...identity, design: {
      name, canSaveDraft, openQuestions, ...(Array.isArray(outputs) && outputs.length ? { outputs } : {}),
      roles: Array.isArray(roles) ? roles.map(({ id, name, agentVersionId, needsAgent }) => ({ id, name, agentVersionId, needsAgent })) : undefined,
      ...(Array.isArray(diagnostics) && diagnostics.length ? { diagnostics: diagnostics.slice(0, 3) } : {}),
    } };
  }
  if (tool === "save_workflow_design") {
    const { taskId, designSessionId, revision, workflowDraftId } = result;
    return { taskId, designSessionId, revision, workflowDraftId, detailTool: "get_workflow" };
  }
  if (["create_agent", "update_agent"].includes(tool) && result.agent && typeof result.agent === "object") {
    const { id, revision, name, description } = result.agent as Record<string, unknown>;
    return { agent: { id, revision, name, description }, detailTool: "get_agent" };
  }
  if (tool === "test_agent") return { runId: result.runId, status: result.status, detailTool: "get_run" };
  return result;
}
