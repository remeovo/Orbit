import { createTool } from "@mastra/core/tools";
import { builderWorkflowToolSchema } from "./builder-workflow-schema.js";
import { expandSerialWorkflow, serialWorkflowToolSchema } from "./builder-serial-workflow.js";
import { previewBuilderWorkflowDesign, parseBuilderWorkflowDesign, type BuilderWorkflowDesign, type AgentBuilderCatalog, type BuilderAgentReference } from "@orbit/runtime-contracts";
import type { BuilderOperations } from "./builder-operations.js";
import { z } from "zod";
/** Workflow 工具只改候选设计，不调用产品发布、测试或写入接口。 */
export function createBuilderWorkflowTool(journal: BuilderOperations, catalog: AgentBuilderCatalog, update: (design: BuilderWorkflowDesign, serial: boolean) => void, knownVersions: readonly BuilderAgentReference[] = []) {
  const inputSchema = knownVersions.length ? z.object({ design: z.union([serialWorkflowToolSchema(knownVersions.length).shape.design, builderWorkflowToolSchema.shape.design]) }).strict() : builderWorkflowToolSchema;
  return createTool({ id: "update_workflow_design", description: (knownVersions.length ? "已有固定版本的串行设计，可用 format:serial 直接提交 inputs、steps、approval、outputs。复杂设计使用完整图。" : "") + "更新整个 Workflow 设计候选：roles、draft、openQuestions。draft 必须是 workflow v2；Agent 节点 config.agentProfileId 使用 role:<角色ID>，agentVersionId 留空待产品层解析。沿用未修改的设计；不要发布、创建卡片或谎称试跑通过。开始节点为每个公开输入明确填写 required。用户说每次都提供的字段设 required:true；只有明确可省略的字段才设 false，不能自行添加默认值。修改方案时保留既有输入行为。结束节点为每个对外字段设置 outputs: [{id,name,dataType,value}]，value 是直接的变量引用；按用户指定的类型填写 dataType。Agent 的 result 是对象，引用文本用 path:['text']（按真实版本 schema）。条件分支只执行一条时，可各接一个结束节点并映射各自的文本；已有 variable 汇合时，可用两支模板各提取文本送入 variable.in，再让结束字段引用 variable 的 result，带 path:['in']。不把汇合对象当作文本。", inputSchema, execute: async ({ design }, context) => {
    const callId = journal.begin(context.agent?.toolCallId);
    try {
      const serial = "format" in design;
      const candidate = parseBuilderWorkflowDesign(serial ? expandSerialWorkflow(design, knownVersions) : design);
      for (const node of candidate.draft.nodes) {
        if (node.kind !== "builtin" || node.type !== "start") continue;
        const field = node.config.inputs.find(input => typeof input.required !== "boolean");
        if (field) throw new Error(`公开输入 ${field.id} 必须明确填写 required。按需求填写 true 或 false，保留已有输入的必填规则。`);
      }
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
      update(candidate, serial);
      journal.finish(callId, { tool: "update_workflow_design", status: "succeeded", detail: `已更新 ${candidate.roles.length} 个角色、${candidate.draft.nodes.length} 个步骤的设计候选`, fields: [] });
      return { ok: true, openQuestions: candidate.openQuestions, roles: candidate.roles.map(role => ({ id: role.id, source: role.agentVersionId ? "existing-version" : "needs-independent-test" })) };
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 380) : "Workflow 设计无效";
      journal.finish(callId, { tool: "update_workflow_design", status: "failed", detail: message, fields: [], error: { code: "BUILDER_TOOL_INVALID", message } });
      return { ok: false, error: message, instruction: "根据错误修改候选，再调用 update_workflow_design。合格方案才可保存。" };
    }
  } });
}
