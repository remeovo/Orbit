import { BUILDER_WORKFLOW_NODE_TYPES } from "@orbit/runtime-contracts";
import { z } from "zod";
/** 明确声明模型可填写的设计字段；端口、时间等机械字段可由产品补齐。 */
const plan = z.object({ name: z.string().min(1).max(36), description: z.string().max(140).default(""), systemPrompt: z.string().min(1).max(1300), preferences: z.string().max(240).default(""), modelId: z.string().min(1).max(200), skillIds: z.array(z.string()).max(24).default([]) }).strict();
const role = z.object({ id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/).describe("流程内稳定角色 ID，例如 translator；不是 Agent 卡片 ID"), purpose: z.string().min(1).max(240), agentVersionId: z.string().max(200).optional().describe("复用时填写目录中的真实固定版本；与 plan 二选一"), plan: plan.optional().describe("缺少合适已有版本时填写新角色配置"), testInputs: z.record(z.unknown()).optional().describe("新角色必须有非空独立测试输入，例如 {text:英文原文}") }).strict();
const endpoint = z.object({ nodeId: z.string(), portId: z.string() }).strict();
const port = z.object({ id: z.string(), name: z.string(), direction: z.enum(["input", "output"]), dataType: z.enum(["any", "string", "number", "integer", "boolean", "object", "array", "binary", "null"]), required: z.boolean().optional(), multiple: z.boolean().optional(), description: z.string().optional() }).strict();
export const builderWorkflowToolSchema = z.object({ design: z.object({
  roles: z.array(role).min(1).max(12),
  openQuestions: z.array(z.string().max(240)).max(8).describe("只列缺少答案且会改变输入、路由、角色或输出的具体问题。每项写成一句可直接作答的问题。收到明确回答后移除对应项。请求审阅、生成草稿或试跑属于后续操作，不列在这里。没有设计问题时用空数组。"),
  draft: z.object({
    schemaVersion: z.literal(2).default(2), id: z.string().max(100).default("workflow-design"), name: z.string().min(1).max(120), summary: z.string().max(500).default(""), revision: z.literal(0).default(0), createdAt: z.number().default(0), updatedAt: z.number().default(0),
    nodes: z.array(z.object({ id: z.string().max(80), type: z.enum(BUILDER_WORKFLOW_NODE_TYPES), kind: z.literal("builtin").default("builtin"), version: z.literal(1).default(1), label: z.string().max(120), position: z.object({ x: z.number(), y: z.number() }).default({ x: 0, y: 0 }), config: z.record(z.unknown()).describe("先读取 read_workflow_components 的该组件契约；Agent 的 agentProfileId 使用 role:<角色ID>，agentVersionId 留空，输入使用 literal 或 variable binding"), ports: z.object({ inputs: z.array(port), outputs: z.array(port) }).optional().describe("可省略，产品根据真实组件配置计算端口") }).strict()).min(3).max(50),
    edges: z.array(z.object({ id: z.string(), source: endpoint, target: endpoint, status: z.literal("valid").default("valid"), label: z.string().optional() }).strict()).min(2).max(100),
  }).strict(),
}).strict() }).strict();
