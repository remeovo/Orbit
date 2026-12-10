import { BUILDER_RUN_LIMITS } from "@orbit/runtime-contracts";
import { redactMastraBoundaryValue } from "../adapters/redaction.js";
import { parseAgentBuilderOperation, type BuilderRuntimeErrorCode, type AgentBuilderEvent, type AgentBuilderOperation } from "@orbit/runtime-contracts";

/** 本轮工具观测；只记录安全摘要，不复制模型参数或目录内容。 */
export class BuilderOperations {
  readonly operations: AgentBuilderOperation[] = [];
  private readonly calls = new Map<string, { index: number; startedAt: number }>();
  private readonly completed = new Set<string>();
  private readonly observed = new Map<string, number>();
  failure = "";
  failureCode: BuilderRuntimeErrorCode = "BUILDER_TOOL_REJECTED";
  constructor(private readonly turnId: string, private readonly emit: (event: AgentBuilderEvent) => void, private readonly signal: AbortSignal, private readonly secrets: string[] = [], private readonly allowedTools = ["read_builder_catalog", "read_agent_plan", "update_agent_plan"], private readonly maxToolCalls: number = BUILDER_RUN_LIMITS.maxToolCalls) {}

  /** 使用 Mastra 调用身份，调用次数与重名冲突由代码约束。 */
  begin(callId: string | undefined) {
    this.signal.throwIfAborted();
    if (this.calls.size >= this.maxToolCalls) {
      this.failureCode = "BUILDER_TOOL_LIMIT";
      this.failure = "本轮工具调用达到上限，请分步完成设计。";
      throw new Error(this.failure);
    }
    if (!callId || this.calls.has(callId)) {
      this.failure = "本轮工具调用身份冲突或超过上限，请分步完成设计。";
      throw new Error(this.failure);
    }
    const call = { index: this.calls.size + 1, startedAt: this.observed.get(callId) ?? Date.now() };
    this.calls.set(callId, call);
    return callId;
  }
  finish(callId: string, operation: Omit<AgentBuilderOperation, "call">) {
    const call = this.calls.get(callId);
    if (!call) throw new Error("工具调用记录缺少开始事件。");
    const finishedAt = Math.max(Date.now(), call.startedAt);
    const item = parseAgentBuilderOperation(redactMastraBoundaryValue({ ...operation, call: { callId, turnId: this.turnId, ...call, finishedAt, durationMs: finishedAt - call.startedAt, effect: ["update_agent_plan", "update_workflow_design"].includes(operation.tool) ? "candidate" : "read" } }, this.secrets));
    this.completed.add(callId);
    this.operations.push(item);
    this.operations.sort((a, b) => a.call!.index - b.call!.index);
    this.emit({ type: "operation", operation: item });
  }
  /** SDK 在进入 execute 前拒绝参数也必须可见，不保存 SDK 错误中的原始参数。 */
  observe(type: string, payload: { toolCallId?: string; toolName?: string; isError?: boolean; result?: unknown }) {
    if (type === "tool-call") {
      if (!this.allowedTools.includes(payload.toolName ?? "")) { this.failure = "模型请求了未授权工具，本轮方案未保存。"; return; }
      if (payload.toolCallId) this.observed.set(payload.toolCallId, Date.now());
    }
    const rejected = payload.result && typeof payload.result === "object" && "error" in payload.result && payload.result.error === true;
    if ((type !== "tool-error" && !(type === "tool-result" && (payload.isError === true || rejected))) || !payload.toolCallId) return;
    if (this.completed.has(payload.toolCallId)) return;
    if (!this.allowedTools.includes(payload.toolName ?? "")) {
      this.failure = "模型请求了未授权工具，本轮方案未保存。"; return;
    }
    const callId = this.calls.has(payload.toolCallId) ? payload.toolCallId : this.begin(payload.toolCallId);
    this.finish(callId, { tool: payload.toolName!, status: "failed", detail: "工具参数或执行被框架拒绝，候选未修改。", fields: [], error: { code: "BUILDER_TOOL_REJECTED", message: "工具参数或执行无效，请检查本轮需求。" } });
  }
}
