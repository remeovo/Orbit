import type { WorkbenchToolCall } from "@orbit/runtime-contracts";

/** 写操作只回传执行摘要与可查询引用，完整配置通过显式读取工具取得，避免重复注入方案。 */
export function workbenchToolOutput(tool: WorkbenchToolCall["tool"], result: Record<string, unknown> | undefined) {
  if (!result) return result;
  const reply = typeof result.reply === "string" ? result.reply : undefined;
  const replyPreview = reply && reply.length > 480 ? { reply: reply.slice(0, 480), replyTruncated: true } : { reply };
  const plan = result.plan && typeof result.plan === "object" ? result.plan as Record<string, unknown> : undefined;
  if (["design_agent", "save_agent_design"].includes(tool)) {
    return { taskId: result.taskId, designSessionId: result.designSessionId, revision: result.revision, agentId: result.agentId, agentRevision: result.agentRevision,
      planSummary: plan ? { name: plan.name, description: plan.description, modelId: plan.modelId, skillIds: plan.skillIds } : undefined,
      ...replyPreview, executionUsage: result.executionUsage, detailTool: "get_agent_design" };
  }
  if (tool === "get_agent_design") {
    // 完整方案已包含用户可编辑字段。画像是重复推导资料，留给专业会话和方案抽屉。
    const { profile: _profile, ...design } = result;
    return design;
  }
  if (tool === "design_workflow") return { ...result, ...replyPreview };
  if (["create_agent", "update_agent"].includes(tool) && result.agent && typeof result.agent === "object") {
    const { id, revision, name, description } = result.agent as Record<string, unknown>;
    return { agent: { id, revision, name, description }, detailTool: "get_agent" };
  }
  if (tool === "test_agent") return { runId: result.runId, status: result.status, detailTool: "get_run" };
  return result;
}
