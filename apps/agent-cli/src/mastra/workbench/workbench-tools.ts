import { createHash } from "node:crypto";
import { createTool } from "@mastra/core/tools";
import { toStandardSchema, type PublicSchema } from "@mastra/core/schema";
import { WORKBENCH_TOOLS, WORKBENCH_WORKFLOW_REPLAY_SCHEMA, WORKBENCH_RUN_LIMITS, parseWorkbenchToolCall, type WorkbenchOperation, type WorkbenchRuntimeInput, type WorkbenchToolId } from "@orbit/runtime-contracts";
import { resolveAgentServiceToken, resolveServiceEndpoint } from "@orbit/service-auth";
import { workbenchToolOutput } from "./workbench-tool-output.js";
import { WorkbenchRuntimeError } from "./workbench-runtime-error.js";

/** 固定受信回调地址，不能从浏览器、模型参数或 Runtime 输入指定任意出口。 */
export function workbenchProductEndpoint(env: NodeJS.ProcessEnv = process.env) {
  const endpoint = resolveServiceEndpoint("/api/workbench/internal/tools", env.ORBIT_WORKBENCH_BFF_URL ?? "http://127.0.0.1:3182");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) throw new Error("本地主助手回调仅支持回环地址。");
  return endpoint;
}
/** 本轮产品工具与委派共用回调和调用额度。 */
export function createWorkbenchToolClient(input: WorkbenchRuntimeInput, signal: AbortSignal, options: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; onDelegation?: (usage: { calls: number; reservedTokens: number; toolCalls: number }) => void } = {}) {
  const endpoint = workbenchProductEndpoint(options.env);
  const token = resolveAgentServiceToken({}, options.env);
  let calls = 0;
  return async (name: WorkbenchToolId, args: Record<string, unknown>, callId: string | undefined, executionSignal = signal) => {
    executionSignal.throwIfAborted();
    if (!input.toolIds.includes(name)) throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "本轮未授权此产品操作。");
    if (++calls > WORKBENCH_RUN_LIMITS.maxToolCalls) throw new WorkbenchRuntimeError("WORKBENCH_TOOL_LIMIT", "本轮产品工具调用达到上限。");
    if (!callId) throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "产品调用缺少稳定身份，未执行操作。");
    const operationId = createHash("sha256").update(`${input.turnId}:${callId}`).digest("hex");
    const call = parseWorkbenchToolCall({ operationId, tool: name, arguments: args });
    const response = await (options.fetchImpl ?? fetch)(endpoint, {
      method: "POST", redirect: "error", signal: executionSignal,
      headers: { "Content-Type": "application/json", "X-Orbit-Workbench-Grant": input.grant, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(call),
    });
    const raw = await response.text();
    if (raw.length > 64000) throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "产品工具结果超过预算，请缩小查询。");
    let payload;
    try { payload = JSON.parse(raw); } catch { throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "产品工具返回格式无效。"); }
    if (!response.ok || payload?.ok !== true) throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "产品工具拒绝调用，请核对当前回合与参数。");
    const operation: WorkbenchOperation | undefined = payload.data;
    if (!operation || typeof operation.id !== "string" || !operation.id || operation.sessionId !== input.sessionId || operation.tool !== call.tool
      || typeof operation.turnId !== "string" || !operation.turnId || typeof operation.status !== "string" || !Array.isArray(operation.resources)) {
      throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "产品工具回执无效，请核对操作记录。");
    }
    // 待核对可引用此前的操作。其他结果必须确认本次调用的身份。
    if (operation.status !== "reconciliation_required" && (operation.id !== call.operationId || operation.turnId !== input.turnId)) {
      throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "产品工具回执与本次调用不一致，请核对操作记录。");
    }
    // 跨回合待核对操作属于原回合，不能把旧用量重复算到当前回合。
    const usage = operation.turnId === input.turnId ? operation.result?.executionUsage : undefined;
    if (usage && typeof usage === "object" && "calls" in usage && "reservedTokens" in usage && "toolCalls" in usage) {
      const { calls, reservedTokens, toolCalls } = usage;
      if (typeof calls === "number" && typeof reservedTokens === "number" && typeof toolCalls === "number"
        && [calls, reservedTokens, toolCalls].every(value => Number.isSafeInteger(value) && value >= 0)) {
        options.onDelegation?.({ calls, reservedTokens, toolCalls });
      }
    }
    return { operationId: operation.id, status: operation.status, result: workbenchToolOutput(call.tool, operation.result, call.arguments), resources: operation.resources, error: operation.error, retryCount: operation.retryCount };
  };
}

/** 为模型区分新输入与原输入复跑，两种入口仍使用相同产品操作和授权。 */
export function createWorkbenchTools(input: Pick<WorkbenchRuntimeInput, "toolIds">, invoke: ReturnType<typeof createWorkbenchToolClient>) {
  const workflowSchema = WORKBENCH_TOOLS.run_workflow.schema;
  const { sourceRunId: _sourceRunId, ...newInputs } = workflowSchema.properties!;
  return Object.fromEntries(input.toolIds.filter(name => name !== "design_agent" && name !== "design_workflow").map(name => {
    const { description, schema } = WORKBENCH_TOOLS[name];
    return [name, createTool({
      id: name, description, inputSchema: toStandardSchema<Record<string, unknown>>((name === "run_workflow" ? { ...workflowSchema, properties: newInputs } : schema) as PublicSchema<Record<string, unknown>>),
      execute: (args, context) => invoke(name, args, context.agent?.toolCallId),
    })];
  }));
}

/** 复跑只允许已选中的来源，同一回合重复调用共享产品操作及回执。 */
export function createWorkbenchReplayTool(sourceRunId: string, invoke: ReturnType<typeof createWorkbenchToolClient>) {
  let receipt: ReturnType<typeof invoke> | undefined;
  return createTool({
    id: "rerun_workflow",
    description: "复用这次运行保存的完整输入，在最新 Workflow 草稿上创建独立运行。仅在当前用户明确要求执行时调用。",
    inputSchema: toStandardSchema<Record<string, unknown>>(WORKBENCH_WORKFLOW_REPLAY_SCHEMA as PublicSchema<Record<string, unknown>>),
    execute: args => {
      if (args.sourceRunId !== sourceRunId) throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "复跑工具指定的来源与本轮原运行不一致。");
      return receipt ??= invoke("run_workflow", { sourceRunId }, "workflow-replay");
    },
  });
}
