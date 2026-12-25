import { randomUUID } from "node:crypto";
import { Agent, MessageList, type DelegationConfig, type SubAgent, type SubAgentStreamResult } from "@mastra/core/agent";
import type { MastraModelConfig } from "@mastra/core/llm";
import type { Processor } from "@mastra/core/processors";
import { toStandardSchema } from "@mastra/core/schema";
import type { ChunkType } from "@mastra/core/stream";
import type { WorkbenchToolId } from "@orbit/runtime-contracts";
import { z } from "zod";
import { WorkbenchRuntimeError } from "./workbench-runtime-error.js";
import type { createWorkbenchToolClient } from "./workbench-tools.js";

const BUILDER_SUBAGENT_NAME = "builder";
const WORKFLOW_SUBAGENT_NAME = "workflow-designer";
export const BUILDER_DELEGATION_TOOL = `agent-${BUILDER_SUBAGENT_NAME}`;
export const WORKFLOW_DELEGATION_TOOL = `agent-${WORKFLOW_SUBAGENT_NAME}`;

const goalSchema = z.string().trim().min(1).max(4000);
const taskId = z.string().trim().min(1).optional();
const workflowId = z.string().trim().min(1);
const originalRequestSchema = z.object({
  workflowId: workflowId.nullish().describe("仅派生已有画布时传用户本轮提供的草稿 ID。从空白设计时省略。"),
  continueAfterDesign: z.boolean().optional().describe("仅当用户明确要求设计之后在同一轮继续生成草稿或执行其他操作时传 true。"),
}).strict();
const originalRequestInput = toStandardSchema(originalRequestSchema);
const designs = [
  {
    id: BUILDER_SUBAGENT_NAME,
    tool: BUILDER_DELEGATION_TOOL,
    callback: "design_agent",
    name: "配置子 Agent",
    description: "委派配置子 Agent，多轮设计或修改 Agent。prompt 是 JSON 对象字符串，必须含 goal，续接传 taskId，编辑已有卡片传 agentId，为 Workflow 补角色同时传 workflowTaskId 和 roleId。仅传 prompt。只更新设计方案，使用 save_agent_design 保存卡片。",
    targets: z.object({ goal: goalSchema, taskId, agentId: z.string().optional(), workflowTaskId: z.string().optional(), roleId: z.string().optional() }).strict(),
  },
  {
    id: WORKFLOW_SUBAGENT_NAME,
    tool: WORKFLOW_DELEGATION_TOOL,
    callback: "design_workflow",
    name: "Workflow 设计子 Agent",
    description: "委派 Workflow 设计子 Agent。仅传 prompt，值是 JSON 对象字符串，包含 goal；续接使用已有 taskId，从当前画布派生新设计使用 workflowId，两者互斥。优先复用固定版本，缺角色或待确认的事项按回执处理。只更新方案。",
    targets: z.object({ goal: goalSchema, taskId, workflowId: workflowId.optional(), continueAfterDesign: z.boolean().optional() }).strict().refine(input => !(input.taskId && input.workflowId)),
  },
] as const;
type Design = typeof designs[number];

/** 通过 Mastra 委派复用现有产品操作；BFF 管理会话、权限、修订和结果。 */
export function createWorkbenchDesignDelegation(toolIds: readonly WorkbenchToolId[], originalWorkflowRequest: string | undefined, invoke: ReturnType<typeof createWorkbenchToolClient>, signal: AbortSignal, onFailure: (tool: string, message?: string) => void, onReview: (receipt: Record<string, unknown>) => void) {
  const active = designs.filter(design => toolIds.includes(design.callback));
  const description = (design: Design) => design.id === WORKFLOW_SUBAGENT_NAME && originalWorkflowRequest !== undefined
    ? "将用户的原始需求交给 Workflow 设计助手，保存可审阅方案。先看方案时传空对象；用户明确要求同轮继续时传 continueAfterDesign:true；从已有画布派生时传原文里的 workflowId。"
    : design.description;
  const pending = new Map<string, { primitiveId: string; prompt: string; callId: string }>();
  const delegation: DelegationConfig = {
    onDelegationStart: ({ primitiveId, prompt, toolCallId }) => {
      const reference = randomUUID();
      pending.set(reference, { primitiveId, prompt, callId: toolCallId });
      return { modifiedPrompt: reference, modifiedInstructions: "" };
    },
    messageFilter: () => [],
    onDelegationComplete: ({ primitiveId, success }) => { if (!success) onFailure(`agent-${primitiveId}`); },
  };

  async function execute(design: Design, messages: Parameters<SubAgent["generate"]>[0], options?: { abortSignal?: AbortSignal }) {
    // 仅接收本轮钩子签发的引用。专业会话由 BFF 解析并校验归属。
    const message = Array.isArray(messages) && messages.length === 1 ? messages[0] : undefined;
    const reference = message && typeof message === "object" && "content" in message && typeof message.content === "string" ? message.content : "";
    const request = pending.get(reference);
    if (!request || request.primitiveId !== design.id) throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "设计委派缺少本轮调用身份。");
    pending.delete(reference);
    const executionSignal = options?.abortSignal ? AbortSignal.any([signal, options.abortSignal]) : signal;
    executionSignal.throwIfAborted();
    let input;
    try {
      const usesOriginalRequest = originalWorkflowRequest !== undefined && design.id === WORKFLOW_SUBAGENT_NAME;
      if (!usesOriginalRequest && request.prompt.length > 8192) throw new Error("委派参数超限");
      input = design.targets.parse(JSON.parse(request.prompt));
    } catch {
      const message = `${design.id === BUILDER_SUBAGENT_NAME ? "配置" : "Workflow 设计"}委派的 prompt 必须是包含 goal 和合法目标 ID 的 JSON 字符串。`;
      onFailure(design.tool, message);
      throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", message);
    }
    const { goal, ...route } = input;
    const continueAfterDesign = "continueAfterDesign" in route && route.continueAfterDesign;
    if ("continueAfterDesign" in route) delete route.continueAfterDesign;
    const result = await invoke(design.callback, { ...route, message: goal }, request.callId, executionSignal);
    if (result.status !== "succeeded") throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", `${design.name}执行失败，请核对工作台操作记录。`);
    if (design.id === WORKFLOW_SUBAGENT_NAME && originalWorkflowRequest !== undefined && !continueAfterDesign && result.result) onReview(result.result);
    return { text: JSON.stringify(result.result), runId: result.operationId };
  }

  function subagent(design: Design, model: MastraModelConfig): SubAgent {
    const identity = new Agent({ id: design.id, name: design.name, model, instructions: "设计助手使用当前设计会话和已固定的产品身份。" });
    return {
      id: design.id,
      getDescription: () => description(design),
      getModel: options => identity.getModel(options),
      hasOwnMemory: () => true,
      __setMemory: () => {},
      getMemory: () => undefined,
      getInstructions: options => identity.getInstructions(options),
      async generate(messages, options) {
        return { ...await execute(design, messages, options), finishReason: "stop", response: {} };
      },
      async stream(messages, options): Promise<SubAgentStreamResult> {
        const result = await execute(design, messages, options);
        return { ...result, text: Promise.resolve(result.text), fullStream: new ReadableStream<ChunkType>({ start(controller) { controller.close(); } }), messageList: new MessageList() };
      },
      async resumeGenerate() { throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "请在下一轮继续原设计任务。"); },
      async resumeStream() { throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "请在下一轮继续原设计任务。"); },
    };
  }
  return {
    delegation: active.length ? delegation : undefined,
    tools: active.map(design => ({ tool: design.tool, description: description(design) })),
    subagents: (model: MastraModelConfig) => active.length ? Object.fromEntries(active.map(design => [design.id, subagent(design, model)])) : undefined,
    inputProcessor: {
      id: "orbit-workbench-design-input",
      processInputStep({ tools }) {
        const designer = tools?.[WORKFLOW_DELEGATION_TOOL];
        if (originalWorkflowRequest === undefined || !designer || typeof designer !== "object" || !("execute" in designer) || typeof designer.execute !== "function") return;
        const nativeExecute = designer.execute;
        const mentionedIds: string[] = originalWorkflowRequest.match(/[\w-]+/g) ?? [];
        const groundedDesigner = {
          ...designer,
          inputSchema: originalRequestInput,
          execute: (args: unknown, context: unknown) => {
            const { workflowId: target, continueAfterDesign } = originalRequestSchema.parse(args);
            if (target && !mentionedIds.includes(target)) {
              const message = "请使用本轮明确提供的 Workflow 草稿 ID。";
              onFailure(WORKFLOW_DELEGATION_TOOL, message);
              throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", message);
            }
            // 原文来自本轮请求，继续执行标记只控制主助手是否进入下一步。
            const prompt = JSON.stringify({ goal: originalWorkflowRequest, ...(target ? { workflowId: target } : {}), continueAfterDesign });
            return nativeExecute({ prompt }, context);
          },
        };
        return { tools: { ...tools, [WORKFLOW_DELEGATION_TOOL]: groundedDesigner } };
      },
    } satisfies Processor,
  };
}
