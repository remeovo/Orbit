import { BUILDER_RUN_LIMITS, builderEndReason, parseBuilderRunProgress, type BuilderEndReason, type BuilderRunProgress } from "./agent-builder-run.js";
import { parseBuilderProfile, type BuilderProfile } from "./agent-builder-profile.js";
import { parseBuilderOperations, type AgentBuilderOperation } from "./agent-builder-operation.js";
/** 本地配置助手一轮的总执行上限，含目录读取、归纳、生成与保存前检查。 */
export const AGENT_BUILDER_TURN_TIMEOUT_MS = BUILDER_RUN_LIMITS.timeoutMs;

/** Runtime 可跨服务传递的结束原因；不接受上游伪装产品保存/授权错误。 */
export const BUILDER_RUNTIME_ERROR_CODES = ["BUILDER_MODEL_UNAVAILABLE", "BUILDER_MODEL_FAILED", "BUILDER_CONTEXT_FAILED", "BUILDER_CONTEXT_LIMIT", "BUILDER_OUTPUT_LIMIT", "BUILDER_OUTPUT_TRUNCATED", "BUILDER_STEP_LIMIT", "BUILDER_EMPTY_RESPONSE", "BUILDER_TOOL_REJECTED", "BUILDER_TIMEOUT", "BUILDER_PROFILE_CHANGED", "BUILDER_PROFILE_INVALID", "BUILDER_TOOL_LIMIT", "BUILDER_RESOURCE_LIMIT"] as const;
export type BuilderRuntimeErrorCode = typeof BUILDER_RUNTIME_ERROR_CODES[number];

/** 回合状态独立于成功聊天历史；终态回放不得重新调用模型。 */
export type AgentBuilderTurn = {
  id: string;
  sessionId: string;
  modelId: string;
  requestFingerprint: string;
  baseRevision: number;
  status: "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
  startedAt: number;
  finishedAt?: number;
  committedRevision?: number;
  error?: { code: string; message: string };
  operations?: AgentBuilderOperation[];
  profile?: BuilderProfile;
  progress?: BuilderRunProgress;
  endReason?: BuilderEndReason;
};

/** 校验跨端回合元数据，避免畸形状态被展示为已保存。 */
export function parseAgentBuilderTurn(value: unknown): AgentBuilderTurn {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("搭建回合记录无效。");
  const data = value as Record<string, unknown>;
  for (const key of ["id", "sessionId", "modelId"]) {
    if (typeof data[key] !== "string" || !data[key] || data[key].length > 200) throw new Error("搭建回合身份无效。");
  }
  if (typeof data.requestFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(data.requestFingerprint)
    || !Number.isSafeInteger(data.baseRevision) || Number(data.baseRevision) < 0
    || !Number.isSafeInteger(data.startedAt) || Number(data.startedAt) < 0
    || !["running", "succeeded", "failed", "cancelled", "interrupted"].includes(String(data.status))) throw new Error("搭建回合状态无效。");
  const terminal = data.status !== "running";
  if (terminal ? !Number.isSafeInteger(data.finishedAt) || Number(data.finishedAt) < Number(data.startedAt) : data.finishedAt !== undefined) throw new Error("搭建回合结束时间无效。");
  if (data.status === "succeeded" ? !Number.isSafeInteger(data.committedRevision) || Number(data.committedRevision) !== Number(data.baseRevision) + 1 : data.committedRevision !== undefined) throw new Error("搭建回合提交修订无效。");
  let error: AgentBuilderTurn["error"];
  if (data.error !== undefined) {
    if (!data.error || typeof data.error !== "object" || Array.isArray(data.error)) throw new Error("搭建回合错误无效。");
    const item = data.error as Record<string, unknown>;
    if (typeof item.code !== "string" || !/^BUILDER_[A-Z_]+$/.test(item.code) || item.code.length > 80 || typeof item.message !== "string" || !item.message || item.message.length > 400) throw new Error("搭建回合错误无效。");
    error = { code: item.code, message: item.message };
  }
  if ((data.status === "running" || data.status === "succeeded") ? !!error : !error) throw new Error("搭建回合错误状态不一致。");
  if (data.endReason !== undefined && data.endReason !== builderEndReason(String(data.status), error?.code)) throw new Error("执行结束原因与状态不一致。");
  const operations = data.operations === undefined ? undefined : parseBuilderOperations(data.operations);
  if (operations?.some(operation => operation.call && operation.call.turnId !== data.id)) throw new Error("回合操作来源无效。");
  return { id: String(data.id), sessionId: String(data.sessionId), modelId: String(data.modelId), requestFingerprint: data.requestFingerprint, baseRevision: Number(data.baseRevision), status: data.status as AgentBuilderTurn["status"], startedAt: Number(data.startedAt), ...(terminal ? { finishedAt: Number(data.finishedAt) } : {}), ...(data.status === "succeeded" ? { committedRevision: Number(data.committedRevision) } : {}), ...(error ? { error } : {}), ...(operations ? { operations } : {}), ...(data.profile !== undefined ? { profile: parseBuilderProfile(data.profile) } : {}), ...(data.progress !== undefined ? { progress: parseBuilderRunProgress(data.progress) } : {}), ...(data.endReason !== undefined ? { endReason: data.endReason as BuilderEndReason } : {}) };
}
