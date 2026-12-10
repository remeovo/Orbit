import { randomUUID } from "node:crypto";
import { Agent, MessageList, type DelegationConfig, type SubAgent, type SubAgentStreamResult } from "@mastra/core/agent";
import type { MastraModelConfig } from "@mastra/core/llm";
import type { ChunkType } from "@mastra/core/stream";
import { z } from "zod";
import { WorkbenchRuntimeError } from "./workbench-runtime-error.js";
import type { createWorkbenchToolClient } from "./workbench-tools.js";

export const BUILDER_SUBAGENT_NAME = "builder";
export const BUILDER_DELEGATION_TOOL = `agent-${BUILDER_SUBAGENT_NAME}`;
export const BUILDER_DELEGATION_DESCRIPTION = "委派配置子 Agent，多轮设计或修改 Agent。prompt 是 JSON 对象字符串，必须含 goal，续接传 taskId，编辑已有卡片传 agentId，为 Workflow 补角色同时传 workflowTaskId 和 roleId。调用只填写 prompt，不传 threadId、resourceId、instructions、maxSteps。只更新设计方案，使用 save_agent_design 保存卡片。";

const targets = z.object({
  goal: z.string().trim().min(1).max(4000),
  taskId: z.string().optional(),
  agentId: z.string().optional(),
  workflowTaskId: z.string().optional(),
  roleId: z.string().optional(),
}).strict();

/** Mastra 委派到现有配置助手的执行入口，BFF 管理会话、权限和结果。 */
export function createWorkbenchBuilderDelegation(invoke: ReturnType<typeof createWorkbenchToolClient>, signal: AbortSignal, onFailure: (message?: string) => void) {
  const pending = new Map<string, { prompt: string; callId: string }>();
  const delegation: DelegationConfig = {
    onDelegationStart: ({ prompt, toolCallId }) => {
      const reference = randomUUID();
      pending.set(reference, { prompt, callId: toolCallId });
      return { modifiedPrompt: reference, modifiedInstructions: "" };
    },
    messageFilter: () => [],
    onDelegationComplete: ({ success }) => { if (!success) onFailure(); },
  };

  async function execute(messages: Parameters<SubAgent["generate"]>[0], options?: { abortSignal?: AbortSignal }) {
    // 仅接收本轮钩子签发的引用。专业会话由 BFF 解析并校验归属。
    const message = Array.isArray(messages) && messages.length === 1 ? messages[0] : undefined;
    const reference = message && typeof message === "object" && "content" in message && typeof message.content === "string" ? message.content : "";
    const request = pending.get(reference);
    if (!request) throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "配置委派缺少本轮调用身份。");
    pending.delete(reference);
    const executionSignal = options?.abortSignal ? AbortSignal.any([signal, options.abortSignal]) : signal;
    executionSignal.throwIfAborted();
    let input;
    try {
      if (request.prompt.length > 8192) throw new Error("委派参数超限");
      input = targets.parse(JSON.parse(request.prompt));
    } catch {
      const message = "配置委派的 prompt 必须是包含 goal 和合法目标 ID 的 JSON 字符串。";
      onFailure(message);
      throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", message);
    }
    const { goal, ...route } = input;
    const result = await invoke("design_agent", { ...route, message: goal }, request.callId, executionSignal);
    if (result.status !== "succeeded") throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "配置子 Agent 执行失败，请核对工作台操作记录。");
    return { text: JSON.stringify(result.result), runId: result.operationId };
  }

  function subagent(model: MastraModelConfig): SubAgent {
    const identity = new Agent({ id: BUILDER_SUBAGENT_NAME, name: "配置子 Agent", model, instructions: "配置助手使用当前设计会话和已固定的产品身份。" });
    return {
      id: BUILDER_SUBAGENT_NAME,
      getDescription: () => BUILDER_DELEGATION_DESCRIPTION,
      getModel: options => identity.getModel(options),
      hasOwnMemory: () => true,
      __setMemory: () => {},
      getMemory: () => undefined,
      getInstructions: options => identity.getInstructions(options),
      async generate(messages, options) {
        return { ...await execute(messages, options), finishReason: "stop", response: {} };
      },
      async stream(messages, options): Promise<SubAgentStreamResult> {
        const result = await execute(messages, options);
        return { ...result, text: Promise.resolve(result.text), fullStream: new ReadableStream<ChunkType>({ start(controller) { controller.close(); } }), messageList: new MessageList() };
      },
      async resumeGenerate() { throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "请在下一轮继续原配置任务。"); },
      async resumeStream() { throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "请在下一轮继续原配置任务。"); },
    };
  }
  return { delegation, subagent };
}
