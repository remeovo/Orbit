import { createTool } from "@mastra/core/tools";
import { builderWorkflowToolSchema } from "./builder-workflow-schema.js";
import { previewBuilderWorkflowDesign, parseBuilderWorkflowDesign, type BuilderWorkflowDesign, type AgentBuilderCatalog } from "@orbit/runtime-contracts";
import type { BuilderOperations } from "./builder-operations.js";
/** Workflow 工具只改候选设计，不调用产品发布、测试或写入接口。 */
export function createBuilderWorkflowTool(journal: BuilderOperations, catalog: AgentBuilderCatalog, update: (design: BuilderWorkflowDesign) => void) {
  return createTool({ id: "update_workflow_design", description: "更新整个 Workflow 设计候选：roles、draft、openQuestions。draft 必须是 workflow v2；Agent 节点 config.agentProfileId 使用 role:<角色ID>，agentVersionId 留空待产品层解析。沿用未修改的设计；不要发布、创建卡片或谎称试跑通过。", inputSchema: builderWorkflowToolSchema, execute: async ({ design }, context) => {
    const callId = journal.begin(context.agent?.toolCallId);
    try {
      const candidate = parseBuilderWorkflowDesign(design);
      for (const role of candidate.roles) {
        if (role.agentVersionId && !catalog.agents?.some(agent => agent.agentVersionId === role.agentVersionId)) throw new Error("固定 Agent 版本不在真实目录中。");
        if (role.plan && (!catalog.models.some(model => model.reference === role.plan!.modelId) || role.plan.skillIds.some(id => !catalog.skills.some(skill => skill.id === id)))) throw new Error("新角色使用了不存在的模型或技能。");
      }
      const preview = previewBuilderWorkflowDesign(candidate, catalog.agents);
      if (!preview.ok) {
        const diagnostics = preview.diagnostics.filter(item => item.severity === "error");
        const message = diagnostics.slice(0, 3).map(item => item.message).join("；").slice(0, 380);
        journal.finish(callId, { tool: "update_workflow_design", status: "failed", detail: message, fields: [], error: { code: "BUILDER_TOOL_INVALID", message } });
        return { ok: false, diagnostics: diagnostics.slice(0, 8), totalErrors: diagnostics.length, instruction: "根据真实校验修正设计后，再调用 update_workflow_design；不要声称已保存。" };
      }
      update(candidate);
      journal.finish(callId, { tool: "update_workflow_design", status: "succeeded", detail: `已更新 ${candidate.roles.length} 个角色、${candidate.draft.nodes.length} 个步骤的设计候选`, fields: [] });
      return { ok: true, openQuestions: candidate.openQuestions, roles: candidate.roles.map(role => ({ id: role.id, source: role.agentVersionId ? "existing-version" : "needs-independent-test" })) };
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 380) : "Workflow 设计无效";
      journal.finish(callId, { tool: "update_workflow_design", status: "failed", detail: message, fields: [], error: { code: "BUILDER_TOOL_INVALID", message } });
      return { ok: false, error: message };
    }
  } });
}
