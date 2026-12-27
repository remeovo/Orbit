import { isControlledWorkflowModelFailure, WORKFLOW_MODEL_FAILURE_CONTROL } from "../models/provider-failure.js";
import { createHash } from "node:crypto";
import {
  DEFAULT_AGENT_CONFIGURATION,
  assertWorkflowJsonBudget,
  stableSerialize,
  validateWorkflowJsonSchema,
  type AgentVersion,
  type AgentNodeConfig,
  type WorkflowExecutionEventIdentity,
} from "@orbit/workflow-core";
import { EVALUATION_DIALOGUE_OUTPUT, EVALUATION_TURN_OUTPUT_BYTES, EVALUATION_TOOL_TRACE_BYTES, EVALUATION_TOOL_TRACE_LIMIT, EVALUATION_TOOL_TRACE_OUTPUT,
  type EvaluationToolCall, type EvaluationToolFixture, type EvaluationTurnEvidence,
} from "@orbit/runtime-contracts";
import type {
  AgentRunResult,
  AgentRunSnapshot,
  AgentRuntimePort,
  StreamAgentCommand,
} from "@orbit/runtime-contracts";
import { workflowWorkerCheckpoints } from "./worker-checkpoint-context.js";
import type { WorkflowNodeExecutor } from "../../workflows/executor-registry.js";

type AgentNodeExecutorOptions = {
  runtime: AgentRuntimePort;
  resolveVersion(
    agentProfileId: string,
    agentVersionId: string,
    context: Parameters<WorkflowNodeExecutor["execute"]>[0],
  ): AgentVersion | undefined;
};

function stableId(prefix: string, parts: readonly string[]): string {
  return `${prefix}-${createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 24)}`;
}

function workflowAgentError(code: string, message: string, details?: Record<string, unknown>): Error {
  return Object.assign(new Error(message), { code, details });
}

function safeRequestContext(value: Record<string, unknown> | undefined): Record<string, unknown> {
  const allowed = ["ownerId", "tenantId", "projectId", "traceId", "correlationId", WORKFLOW_MODEL_FAILURE_CONTROL];
  return Object.fromEntries(allowed.flatMap((key) => value?.[key] === undefined ? [] : [[key, value[key]]]));
}

const defaultTextSchema = stableSerialize(DEFAULT_AGENT_CONFIGURATION.outputSchema);

function parseAgentOutput(text: string, native: boolean): Record<string, unknown> | undefined {
  const trimmed = text.trim();
  // 兼容旧版本的普通文本，以及显式返回 JSON 对象的 Agent。
  const startsWithJsonKey = /^\{\s*"/.test(trimmed);
  if (native || startsWithJsonKey || (trimmed.startsWith("{") && trimmed.endsWith("}"))) {
    try {
      const value: unknown = JSON.parse(trimmed);
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {
      // 明确按 JSON 输出的内容解析失败时，由执行器报告节点错误。
    }
  }
  return native || startsWithJsonKey ? undefined : { text };
}

function isTerminalAgentRun(run: AgentRunSnapshot | null | undefined): run is AgentRunSnapshot {
  return run?.status === "succeeded" || run?.status === "failed" || run?.status === "cancelled";
}

/** 由父 run、父节点实例和 attempt 派生稳定 Agent child run identity。 */
export function deriveChildAgentRunId(
  parentRunId: string,
  parentNodeInstanceId: string,
  attempt: number,
): string {
  return stableId("agent-child", [parentRunId, parentNodeInstanceId, String(attempt)]);
}

/** 阶段 E Agent 节点通过 AgentRuntimePort 执行固定发布版本。 */
export class MastraWorkflowAgentNodeExecutor implements WorkflowNodeExecutor {
  readonly identity = { id: "workflow.agent", version: 1 } as const;

  constructor(private readonly options: AgentNodeExecutorOptions) {}

  async execute(context: Parameters<WorkflowNodeExecutor["execute"]>[0]) {
    const node = context.node;
    if (node.kind !== "agent") throw new Error(`Agent node executor 收到非 Agent 节点 ${node.id}。`);
    const config = node.config as AgentNodeConfig;
    const version = this.options.resolveVersion(config.agentProfileId, config.agentVersionId, context);
    if (
      !version
      || version.id !== config.agentVersionId
      || version.agentProfileId !== config.agentProfileId
      || version.contentHash !== node.childRun.contentHash
    ) {
      throw workflowAgentError(
        "WORKFLOW_AGENT_VERSION_NOT_FOUND",
        `Agent 节点 ${node.id} 引用的发布版本不存在或 identity 不匹配。`,
        { parentNodeId: node.id, agentProfileId: config.agentProfileId, agentVersionId: config.agentVersionId },
      );
    }
    const outputSchema = stableSerialize(version.outputSchema);
    if (outputSchema !== stableSerialize(config.outputSchema)) {
      throw workflowAgentError(
        "WORKFLOW_AGENT_OUTPUT_SCHEMA_MISMATCH",
        `Agent 节点 ${node.id} 的输出 schema 与发布版本不一致。`,
        { parentNodeId: node.id, agentVersionId: version.id },
      );
    }
    const plainText = version.outputMode !== "native" && outputSchema === defaultTextSchema;
    const outputInstruction = plainText
      ? "Return the result directly as plain text or Markdown. Do not wrap the result in a JSON object or escape its line breaks."
      : `Return a JSON object matching this output schema. Do not wrap it in Markdown: ${outputSchema}`;
    const ownerId = typeof context.requestContext?.ownerId === "string"
      ? context.requestContext.ownerId.trim()
      : "";
    if (!ownerId) {
      throw workflowAgentError(
        "WORKFLOW_AGENT_OWNER_REQUIRED",
        `Agent 节点 ${node.id} 缺少可信 ownerId。`,
        { parentNodeId: node.id },
      );
    }
    const nodeInstanceId = context.nodeInstanceId ?? node.id;
    const childRunId = deriveChildAgentRunId(context.runId, nodeInstanceId, context.attempt);
    const childIdentity = { ...context.executionIdentity, childRunId };
    const identityParts = [context.runId, nodeInstanceId];
    const inputs = Object.fromEntries(await Promise.all(Object.entries(config.inputBindings).map(async ([key, value]) => (
      [key, await context.variables.resolveValue(value)]
    ))));
    const scope = workflowWorkerCheckpoints.getStore();
    const checkpoints = scope?.attemptId === context.runId ? scope : undefined;
    const saved = checkpoints?.results.get(node.id);
    const agentVersion = { id: version.id, agentProfileId: version.agentProfileId, version: version.version,
      contentHash: version.contentHash, modelId: version.modelId };
    if (saved) {
      context.signal.throwIfAborted();
      validateOutput(saved, version, node.id);
      context.emitInput?.(inputs, context.executionIdentity ?? {}, agentVersion);
      context.emitLog("info", "Agent output restored from a confirmed Worker checkpoint");
      return { outputs: { result: saved } };
    }
    context.emitInput?.(inputs, childIdentity, agentVersion);
    const fixtures = context.requestContext?.__evaluationToolFixtures as EvaluationToolFixture[] | undefined;
    const command: StreamAgentCommand & { runId: string } = {
      ...(fixtures === undefined ? {} : { evaluationToolFixtures: fixtures, memory: false }),
      runId: childRunId,
      agentId: version.agentProfileId,
      agentVersion: version.id,
      modelId: version.modelId,
      ...(version.outputMode === "native" ? { structuredOutput: { schema: version.outputSchema } } : {}),
      skillBindings: structuredClone(version.skillPolicy.bindings),
      sessionId: stableId("workflow-agent-session", identityParts),
      resourceId: stableId("workflow-resource", [ownerId, context.runId]),
      // 恢复的新尝试从相同产品输入开始，避免把旧尝试的半截对话读回模型。
      threadId: stableId("workflow-agent-thread", context.recovering && context.attempt > 1 ? [...identityParts, childRunId] : identityParts),
      messages: [
        ...version.instructions.map((content) => ({ role: "system" as const, content })),
        { role: "system", content: outputInstruction },
        { role: "user", content: stableSerialize(inputs) },
      ],
      requestContext: {
        ...safeRequestContext(context.requestContext),
        ownerId,
        parentWorkflowRunId: context.runId,
        parentWorkflowId: context.workflowId,
        parentNodeId: node.id,
        parentNodeInstanceId: nodeInstanceId,
        childRunId,
        agentVersionContentHash: version.contentHash,
      },
      policy: {
        allowedToolIds: [...version.toolPolicy.allowedToolIds],
        allowedSkillIds: version.skillPolicy.bindings.map((binding) => binding.skillId),
      },
    };
    const followUps = context.requestContext?.__evaluationFollowUps as Record<string, unknown>[] | undefined;
    if (!followUps) {
      const first = await this.runTurn(context, command, version, childIdentity);
      if (checkpoints) await checkpoints.save({ nodeId: node.id, result: first.output }, context.signal);
      return { outputs: { result: first.output, ...(fixtures === undefined ? {} : { [EVALUATION_TOOL_TRACE_OUTPUT]: first.toolCalls }) }, eventIdentity: childIdentity };
    }

    const turns: EvaluationTurnEvidence[] = [];
    const messages = [...command.messages];
    const userInputs = [inputs, ...followUps];
    for (const [index, input] of userInputs.entries()) {
      try {
        context.signal.throwIfAborted();
        const runId = index === 0 ? childRunId : stableId("agent-dialogue-turn", [childRunId, String(index)]);
        if (index > 0) messages.push({ role: "user", content: stableSerialize(input) });
        const turn = await this.runTurn(context, { ...command, runId, messages: [...messages],
          requestContext: { ...command.requestContext, childRunId: runId } }, version, childIdentity);
        if (Buffer.byteLength(turn.text) > EVALUATION_TURN_OUTPUT_BYTES) {
          throw workflowAgentError("WORKFLOW_AGENT_DIALOGUE_OUTPUT_LIMIT", "本轮回答超过多轮评测的回放上限。");
        }
        turns.push({ output: turn.output, toolCalls: turn.toolCalls });
        // Feed the actual reply back within this case. Runtime Memory remains disabled.
        messages.push({ role: "assistant", content: turn.text });
      } catch (error) {
        const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "WORKFLOW_AGENT_FAILED";
        throw workflowAgentError(code, error instanceof Error ? error.message : String(error), {
          ...(error instanceof Error && "details" in error && typeof error.details === "object" ? error.details : {}),
          [EVALUATION_DIALOGUE_OUTPUT]: turns, failedTurn: index,
        });
      }
    }
    return { outputs: { result: turns.at(-1)!.output, [EVALUATION_DIALOGUE_OUTPUT]: turns }, eventIdentity: childIdentity };
  }

  private async runTurn(context: Parameters<WorkflowNodeExecutor["execute"]>[0], command: StreamAgentCommand & { runId: string },
    version: AgentVersion, childIdentity: WorkflowExecutionEventIdentity) {
    const { runId: childRunId, evaluationToolFixtures: fixtures } = command;
    const { node } = context;
    const toolCalls = new Map<string, EvaluationToolCall>();
    let toolTraceBytes = 0;
    let incompleteTrace = false;
    // 已落库的子运行可供普通 Workflow 恢复，评测证据仍来自本次隔离执行。
    const stored = context.recovering && fixtures === undefined ? await this.options.runtime.getRun(childRunId) : undefined;
    let final = stored && "text" in stored && "toolExecutions" in stored ? stored as AgentRunResult : undefined;
    let streamFailure: unknown;
    let cancellation: Promise<AgentRunSnapshot> | undefined;
    const cancelChild = (): Promise<AgentRunSnapshot> => {
      cancellation ??= (async () => {
        let cancelled: AgentRunSnapshot | undefined;
        let cancelFailure: unknown;
        try {
          cancelled = await this.options.runtime.cancel({ runId: childRunId, reason: "parent workflow cancelled" });
        } catch (error) {
          cancelFailure = error;
        }
        const queried = await this.options.runtime.getRun(childRunId);
        const terminal = isTerminalAgentRun(queried) ? queried : isTerminalAgentRun(cancelled) ? cancelled : undefined;
        if (!terminal) {
          throw workflowAgentError(
            "WORKFLOW_AGENT_CANCEL_UNCONFIRMED",
            `Agent child run ${childRunId} 取消后未收敛到稳定终态。`,
            {
              parentNodeId: node.id,
              childRunId,
              cancelError: cancelFailure instanceof Error ? cancelFailure.message : cancelFailure,
              observedStatus: queried?.status ?? cancelled?.status,
            },
          );
        }
        return terminal;
      })();
      return cancellation;
    };
    const onAbort = () => { void cancelChild().catch(() => undefined); };
    context.signal.addEventListener("abort", onAbort, { once: true });
    try {
      for await (const event of final ? [] : this.options.runtime.stream(command)) {
        if (event.type === "text.delta") context.emitDelta(event.delta, childIdentity);
        if (event.type === "tool.call") {
          context.emitLog("info", `Agent Tool ${event.toolId} started (${event.callId})`, childIdentity);
          if (fixtures !== undefined && !incompleteTrace && !toolCalls.has(event.callId)) {
            const call = { toolId: event.toolId, args: event.input };
            try {
              toolTraceBytes += assertWorkflowJsonBudget(call, EVALUATION_TOOL_TRACE_BYTES);
              if (event.input === undefined || toolTraceBytes > EVALUATION_TOOL_TRACE_BYTES || toolCalls.size >= EVALUATION_TOOL_TRACE_LIMIT) {
                incompleteTrace = true;
              } else toolCalls.set(event.callId, call);
            } catch { incompleteTrace = true; }
          }
        }
        if (event.type === "tool.result") {
          context.emitLog(
            event.result.status === "failed" ? "error" : "info",
            `Agent Tool ${event.result.toolId} ${event.result.status}`,
            childIdentity,
          );
        }
        if (event.type === "usage") context.emitLog("debug", `Agent usage ${stableSerialize(event.usage)}`, childIdentity);
        if (event.type === "run.final") final = event.result;
      }
    } catch (error) {
      streamFailure = error;
    } finally {
      context.signal.removeEventListener("abort", onAbort);
    }
    if (context.signal.aborted) {
      const terminal = await cancelChild();
      throw workflowAgentError("WORKFLOW_AGENT_CANCELLED", `Agent child run ${childRunId} 已随父 Workflow 取消。`, {
        parentNodeId: node.id,
        childRunId,
        childStatus: terminal.status,
      });
    }
    if (streamFailure) {
      throw workflowAgentError(
        "WORKFLOW_AGENT_FAILED",
        streamFailure instanceof Error ? streamFailure.message : `Agent child run ${childRunId} 流式执行失败。`,
        { parentNodeId: node.id, childRunId, agentVersionId: version.id },
      );
    }
    if (!final || final.status !== "succeeded") {
      if (final?.error && isControlledWorkflowModelFailure(final.error.code)) {
        throw workflowAgentError(final.error.code, final.error.message, {
          ...final.error.details, parentNodeId: node.id, childRunId, agentVersionId: version.id,
        });
      }
      throw workflowAgentError(
        final?.status === "cancelled" ? "WORKFLOW_AGENT_CANCELLED" : "WORKFLOW_AGENT_FAILED",
        final?.error?.message ?? `Agent child run ${childRunId} 未成功完成。`,
        { parentNodeId: node.id, childRunId, agentVersionId: version.id },
      );
    }
    const output = parseAgentOutput(final.text, version.outputMode === "native");
    if (!output) {
      throw workflowAgentError(
        "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID",
        `Agent child run ${childRunId} 返回的 JSON 不是有效对象。`,
        { parentNodeId: node.id, childRunId, agentVersionId: version.id },
      );
    }
    validateOutput(output, version, node.id, childRunId);
    return {
      output, text: final.text,
      toolCalls: incompleteTrace || final.toolExecutions.some(call => !toolCalls.has(call.callId)) ? null : [...toolCalls.values()],
    };
  }
}

function validateOutput(output: Record<string, unknown>, version: AgentVersion, nodeId: string, childRunId?: string) {
  const schemaDiagnostics = validateWorkflowJsonSchema(output, version.outputSchema, nodeId, ["output"]);
  if (schemaDiagnostics.some(item => item.severity === "error")) {
    throw workflowAgentError("WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID", `${childRunId ? `Agent child run ${childRunId}` : `Agent 节点 ${nodeId}`} 的输出不符合发布版本 schema。`,
      { parentNodeId: nodeId, childRunId, agentVersionId: version.id, schemaDiagnostics });
  }
}
