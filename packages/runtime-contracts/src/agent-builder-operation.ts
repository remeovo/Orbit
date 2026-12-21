import { BUILDER_RUN_LIMITS } from "./agent-builder-run.js";
import { parseBuilderRequirements, type BuilderRequirementReference } from "./agent-builder-sources.js";
/** 已完成的受控工具调用，不保存完整入参、工具结果或模型推理。 */
export type BuilderToolCall = {
  callId: string; turnId: string; index: number;
  startedAt: number; finishedAt: number; durationMs: number;
  effect: "read" | "candidate";
};
/** 工具成功只改变本轮候选；Session 是否提交由回合终态决定。 */
export type AgentBuilderOperation = {
  tool: string; status: "succeeded" | "failed"; detail: string; fields: string[];
  call?: BuilderToolCall;
  requirements?: BuilderRequirementReference[];
  error?: { code: string; message: string };
};

/** 操作记录统一校验；没有 call 的旧历史保持兼容。 */
export function parseAgentBuilderOperation(value: unknown): AgentBuilderOperation {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("搭建操作格式无效。");
  const data = value as Record<string, unknown>;
  if (!["read_builder_catalog", "read_agent_plan", "update_agent_plan", "update_workflow_design", "read_workflow_components"].includes(String(data.tool))
    || (data.status !== "succeeded" && data.status !== "failed")
    || typeof data.detail !== "string" || data.detail.length > 2000
    || !Array.isArray(data.fields) || data.fields.length > 6 || new Set(data.fields).size !== data.fields.length
    || data.fields.some(field => typeof field !== "string" || !["name", "description", "systemPrompt", "preferences", "modelId", "skillIds"].includes(field))
    || (data.tool !== "update_agent_plan" && data.fields.length > 0) || (data.status === "failed" && data.fields.length > 0)) throw new Error("搭建操作格式无效。");
  const requirements = data.requirements === undefined ? undefined : parseBuilderRequirements(data.requirements);
  if (requirements && (data.tool !== "update_agent_plan" || data.status !== "succeeded" || requirements.some(item => !(data.fields as string[]).includes(item.field)))) throw new Error("引用只能属于成功修改的字段。");
  let call: BuilderToolCall | undefined;
  if (data.call !== undefined) {
    if (!data.call || typeof data.call !== "object" || Array.isArray(data.call)) throw new Error("搭建工具关联无效。");
    const c = data.call as Record<string, unknown>;
    if (typeof c.callId !== "string" || !c.callId || c.callId.length > 200 || typeof c.turnId !== "string" || !/^[\w-]{1,80}$/.test(c.turnId)
      || ["index", "startedAt", "finishedAt", "durationMs"].some(key => !Number.isSafeInteger(c[key]) || Number(c[key]) < 0)
      || Number(c.index) < 1 || Number(c.index) > BUILDER_RUN_LIMITS.maxToolCalls || Number(c.finishedAt) < Number(c.startedAt)
      || Number(c.finishedAt) - Number(c.startedAt) !== Number(c.durationMs)
      || c.effect !== (["update_agent_plan", "update_workflow_design"].includes(String(data.tool)) ? "candidate" : "read")) throw new Error("搭建工具关联无效。");
    call = { callId: c.callId, turnId: c.turnId, index: Number(c.index), startedAt: Number(c.startedAt), finishedAt: Number(c.finishedAt), durationMs: Number(c.durationMs), effect: c.effect as BuilderToolCall["effect"] };
  }
  let error: AgentBuilderOperation["error"];
  if (data.error !== undefined) {
    if (data.status !== "failed" || !data.error || typeof data.error !== "object" || Array.isArray(data.error)) throw new Error("搭建工具错误无效。");
    const e = data.error as Record<string, unknown>;
    if (typeof e.code !== "string" || !/^BUILDER_TOOL_[A-Z_]{1,50}$/.test(e.code) || typeof e.message !== "string" || !e.message || e.message.length > 400) throw new Error("搭建工具错误无效。");
    error = { code: e.code, message: e.message };
  }
  return { tool: String(data.tool), status: data.status, detail: data.detail, fields: [...data.fields], ...(call ? { call } : {}), ...(requirements ? { requirements } : {}), ...(error ? { error } : {}) };
}

/** 校验有限的调用摘要列表，拒绝重复 ID 和伪造的调用序号。 */
export function parseBuilderOperations(value: unknown) {
  if (!Array.isArray(value) || value.length > BUILDER_RUN_LIMITS.maxToolCalls) throw new Error("回合操作数量无效。");
  const operations = value.map(parseAgentBuilderOperation);
  if (operations.some((operation, index) => operation.call && operation.call.index !== index + 1)
    || new Set(operations.flatMap(operation => operation.call ? [operation.call.callId] : [])).size !== operations.filter(operation => operation.call).length) throw new Error("回合工具调用顺序无效。");
  return operations;
}
