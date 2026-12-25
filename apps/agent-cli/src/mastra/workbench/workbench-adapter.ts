import { resolveAgentServiceToken } from "@orbit/service-auth";
import { randomUUID } from "node:crypto";
import type { Mastra } from "@mastra/core/mastra";
import type { Processor } from "@mastra/core/processors";
import { standardSchemaToJSONSchema } from "@mastra/core/schema";
import { WORKBENCH_RUN_LIMITS as limits, BUILDER_RUN_LIMITS, builderModelBlockedReason, isWorkbenchToolId, WORKBENCH_TOOLS, WORKBENCH_TOOL_MAX_RETRIES, type WorkbenchRuntimeInput, type WorkbenchRuntimeEvent, type AgentExecutionContext } from "@orbit/runtime-contracts";
import { ModelCatalog } from "../models/model-catalog.js";
import { MastraAgentDefinitionRegistry } from "../agents/definition-registry.js";
import { OrbitMastraAgentExecutionResolver } from "../agents/execution-resolver.js";
import { ModelPolicyRejection, ModelPolicyService, type ModelPolicyServiceLike } from "../../services/model-policy-service.js";
import { BuilderRuntimeError } from "../builder/builder-runtime-error.js";
import { BuilderRun } from "../builder/builder-run.js";
import { builderTokens } from "../builder/builder-context.js";
import { BuilderTextRedactor } from "../builder/builder-text-redactor.js";
import { redactMastraBoundaryValue } from "../adapters/redaction.js";
import { createWorkbenchReplayTool, createWorkbenchToolClient, createWorkbenchTools } from "./workbench-tools.js";
import { prepareWorkbenchContext } from "./workbench-context.js";
import { summarizeBuilderHistory } from "../builder/builder-summary.js";
import { usesOriginalWorkflowRequest } from "./workbench-identity.js";
import { createWorkbenchDesignDelegation } from "./workbench-design-delegation.js";
import { WorkbenchRuntimeError } from "./workbench-runtime-error.js";
import { loadWorkbenchImages } from "./workbench-images.js";
import { workbenchReplayInstructions, workbenchReplayRequest } from "./workbench-replay.js";
import { workbenchAttachmentTrial, workbenchAttachmentTrialInstructions } from "./workbench-attachment-trial.js";
import { fitWorkbenchStep } from "./workbench-step-context.js";

/** Mastra 主助手适配：仅装配身份、有限上下文和产品工具，不包含产品业务写入。 */
export class MastraWorkbenchAdapter {
  constructor(private readonly options: { mastra: Mastra; catalog?: ModelCatalog; policy?: ModelPolicyServiceLike; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }) {}
  async turn(input: WorkbenchRuntimeInput, emit: (event: WorkbenchRuntimeEvent) => void, originalSignal: AbortSignal) {
    if (!input || typeof input.sessionId !== "string" || typeof input.turnId !== "string" || typeof input.modelId !== "string" || !input.modelId
      || !Number.isSafeInteger(input.sessionRevision) || input.sessionRevision < 0
      || typeof input.grant !== "string" || !/^[\w-]{64}$/.test(input.grant) || typeof input.message !== "string" || !input.message.trim() || input.message.length > 4000
      || input.attachments !== undefined && (!Array.isArray(input.attachments) || input.attachments.length > 8)
      || !Array.isArray(input.toolIds) || !input.toolIds.every(isWorkbenchToolId) || new Set(input.toolIds).size !== input.toolIds.length
      || !Array.isArray(input.operations) || input.operations.length > 50 || !Array.isArray(input.history) || input.history.length > 500 || !Array.isArray(input.tasks) || input.tasks.length > 24 || !Array.isArray(input.resources) || input.resources.length > 100 || JSON.stringify(input).length > 1000000) throw new WorkbenchRuntimeError("WORKBENCH_INPUT_INVALID", "主助手上下文无效或超限。");
    const timeout = new AbortController(), timer = setTimeout(() => timeout.abort(), limits.timeoutMs);
    const signal = AbortSignal.any([originalSignal, timeout.signal]);
    const registered = new Set<string>();
    try {
      signal.throwIfAborted();
      const catalog = this.options.catalog ?? new ModelCatalog();
      if (builderModelBlockedReason(catalog.describe(input.modelId))) throw new WorkbenchRuntimeError("WORKBENCH_MODEL_UNAVAILABLE", "规划模型不支持工具或连接不可用。");
      const secrets = [input.grant, resolveAgentServiceToken({}, this.options.env) ?? ""];
      const model = catalog.resolve(input.modelId, { tools: true });
      const modelKey = model.apiKey;
      if (modelKey) secrets.push(modelKey);
      let delegated = { calls: 0, reservedTokens: 0, toolCalls: 0 };
      let rejectedTool = false;
      let launchReply: string | undefined;
      const replay = workbenchReplayRequest(input);
      const attachmentTrial = replay ? undefined : workbenchAttachmentTrial(input);
      let attachmentTrialRevision: number | undefined;
      const sourceRunId = replay && "sourceRunId" in replay ? replay.sourceRunId : undefined;
      let workflowPendingReply: string | undefined;
      let savedWorkflowReview: string | undefined;
      let workflowActionError: WorkbenchRuntimeError | undefined;
      const failedReads = new Map<string, string>();
      const execute = createWorkbenchToolClient(input, signal, { ...this.options, onDelegation: usage => { delegated = { calls: Math.max(delegated.calls, usage.calls), reservedTokens: Math.max(delegated.reservedTokens, usage.reservedTokens), toolCalls: Math.max(delegated.toolCalls, usage.toolCalls) }; } });
      const invoke: typeof execute = async (tool, args, callId, executionSignal) => {
        if (attachmentTrial && (tool === "get_workflow" || tool === "run_workflow")) {
          if (args.workflowId !== attachmentTrial.workflowId) throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "试跑目标与本轮指定的 Workflow 不一致。");
          if (tool === "run_workflow") {
            const [file, ...others] = Array.isArray(args.inputFiles) ? args.inputFiles : [];
            if (attachmentTrialRevision === undefined || args.revision !== attachmentTrialRevision || others.length
              || file?.fileId !== attachmentTrial.inputFile.fileId || file?.inputKey !== attachmentTrial.inputFile.inputKey
              || args.inputs && Object.keys(args.inputs).length) {
              throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", "请使用本轮读取的草稿修订和指定的附件输入。");
            }
            callId = "workflow-attachment-trial";
          }
        }
        const receipt = await execute(tool, args, callId, executionSignal);
        if (attachmentTrial && tool === "get_workflow" && receipt.status === "succeeded") {
          const workflow = receipt.result?.workflow;
          if (workflow && typeof workflow === "object" && "id" in workflow && workflow.id === attachmentTrial.workflowId
            && "revision" in workflow && typeof workflow.revision === "number" && Number.isSafeInteger(workflow.revision)) {
            attachmentTrialRevision = workflow.revision;
          }
        }
        if (receipt.status === "failed" && WORKBENCH_TOOLS[tool].effect === "read") {
          const message = typeof receipt.error?.message === "string" ? receipt.error.message : "请稍后再试。";
          const retries = receipt.retryCount;
          const retryNote = retries && Number.isSafeInteger(retries) && retries > 0 && retries <= WORKBENCH_TOOL_MAX_RETRIES ? `（已重试 ${retries} 次）` : "";
          failedReads.set(tool, `${retryNote}。${message}`);
        }
        if (receipt.status === "failed" && receipt.error && ((tool === "run_workflow" || tool === "test_agent") && ["WORKBENCH_WORKFLOW_INPUT_INVALID", "WORKBENCH_ATTACHMENT_NOT_FOUND"].includes(receipt.error.code)
          || tool === "save_workflow_design" && receipt.error.code === "WORKBENCH_DESIGN_PENDING"
          || tool === "bind_workflow_draft_agent" && ["WORKBENCH_DESIGN_PENDING", "WORKBENCH_WORKFLOW_INPUT_INVALID", "WORKBENCH_CONFLICT"].includes(receipt.error.code))) {
          const message = String(redactMastraBoundaryValue(receipt.error.message, secrets)).slice(0, 380);
          workflowActionError = new WorkbenchRuntimeError(receipt.error.code, message);
        }
        if (tool === "design_workflow" && receipt.status === "succeeded" && receipt.result?.design === null) {
          workflowPendingReply = typeof receipt.result.reply === "string" ? receipt.result.reply : "";
        }
        if ((tool === "test_agent" || tool === "run_workflow") && receipt.status === "succeeded"
          && typeof receipt.result?.runId === "string" && receipt.result.runId
          && (!sourceRunId || receipt.result.sourceRunId === sourceRunId && receipt.result.runId !== sourceRunId)
          && (!attachmentTrial || receipt.result.workflowId === attachmentTrial.workflowId && receipt.result.revision === attachmentTrialRevision)
          && receipt.resources.some(resource => resource?.type === "run" && resource.id === receipt.result?.runId)) {
          launchReply = sourceRunId
            ? "已按原输入发起新的运行。你可以打开「查看结果」跟踪进度。"
            : "已启动运行。你可以打开「查看结果」跟踪进度。";
        }
        return receipt;
      };
      const tools = {
        ...(replay ? {} : createWorkbenchTools(attachmentTrial ? { toolIds: ["get_workflow", "run_workflow"] } : input, invoke)),
        ...(sourceRunId ? { rerun_workflow: createWorkbenchReplayTool(sourceRunId, invoke) } : {}),
      };
      let delegationError: string | undefined;
      const rejectedNames = new Set<string>();
      const designDelegation = createWorkbenchDesignDelegation(replay || attachmentTrial ? [] : input.toolIds, usesOriginalWorkflowRequest(input) ? input.message : undefined, invoke, signal, (tool, message) => {
        delegationError ??= message;
        rejectedTool = true;
        rejectedNames.add(tool);
      }, receipt => {
        if (typeof receipt.taskId !== "string" || !receipt.design || typeof receipt.design !== "object") return;
        const design = receipt.design as Record<string, unknown>;
        if (typeof design.name !== "string") return;
        savedWorkflowReview = `已保存「${design.name}」的 Workflow 方案。可以在右栏查看并确认。`;
        const questions = Array.isArray(design.openQuestions) ? design.openQuestions.filter((item): item is string => typeof item === "string") : [];
        if (questions.length) savedWorkflowReview += `\n\n${questions.join("\n")}`;
      });
      const activeTools = [...Object.keys(tools), ...designDelegation.tools.map(({ tool }) => tool)];
      const registeredTools = new Set(activeTools);
      const registry = new MastraAgentDefinitionRegistry({ mastra: { addAgent: (agent, key) => { const id = key ?? agent.id; if (!id) throw new Error("主助手注册缺少身份。"); registered.add(id); return this.options.mastra.addAgent(agent, key); } } });
      const resolver = new OrbitMastraAgentExecutionResolver({ registry, modelCatalog: catalog, modelPolicyService: this.options.policy ?? new ModelPolicyService(), defaultModel: input.modelId,
        promptSource: { core: "", tools: [], skills: [], rules: [] }, resolveTools: async command => command.agentId.startsWith("orbit-builder-summary-") ? {} : tools,
        resolveSubagents: (command, model) => command.agentId.startsWith("orbit-builder-summary-") ? undefined : designDelegation.subagents(model) });
      const contextWindow = Math.min(limits.maxContextTokens, catalog.describe(input.modelId).contextWindowTokens ?? limits.maxContextTokens);
      const outputTokens = Math.min(limits.maxOutputTokens, Math.floor(contextWindow / 4));
      const run = new BuilderRun(event => { if (event.type === "progress") emit(event); }, signal, contextWindow, { maxModelCalls: limits.maxModelCalls, maxReservedTokens: limits.maxReservedTokens });
      const toolCost = builderTokens(Object.entries(tools).map(([name, tool]) => ({ name, description: tool.description, schema: standardSchemaToJSONSchema(tool.inputSchema!) })))
        + designDelegation.tools.reduce((sum, { description }) => sum + builderTokens(description) + 512, 0);
      let budgetError: Error | undefined;
      const images = await loadWorkbenchImages(input, model, signal, this.options.env, this.options.fetchImpl);
      const imageTokens = images.length * 1000;
      const guard = (phase: "generation" | "summary") => ({ id: "orbit-workbench-budget", processInputStep: async ({ messages, systemMessages, abort }) => {
        const estimate = (candidate: typeof messages) => builderTokens({ systemMessages, messages: candidate.map(({ role, content }) => ({ role, content: content.parts.map(part => part.type === "file" ? { type: part.type } : part) })) }) + (phase === "generation" ? toolCost + imageTokens : 0);
        const reserve = phase === "generation" ? outputTokens : BUILDER_RUN_LIMITS.summaryOutputTokens;
        try {
          if (rejectedTool) throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", `产品操作未完成${delegationError ? `（${delegationError}）` : ""}${rejectedNames.size ? `（参数或工具错误：${[...rejectedNames].join("、")}）` : ""}，请核对操作记录；当前回合不自动重试。`);
          const progress = run.snapshot();
          const totalCalls = progress.generation.calls + progress.summary.calls + delegated.calls;
          const remainingTokens = limits.maxReservedTokens - progress.reservedTokens - delegated.reservedTokens;
          if (totalCalls >= limits.maxModelCalls) throw new WorkbenchRuntimeError("WORKBENCH_CONTEXT_LIMIT", "本轮模型调用已达到执行上限，已产生的结果保留。");
          const available = Math.min(contextWindow, remainingTokens) - reserve;
          const next = phase === "generation" && available > 0 ? fitWorkbenchStep(messages, available, estimate) : { messages, cost: estimate(messages) };
          if (next.cost > available) {
            const readFile = phase === "generation" && messages.some(message => message.content.parts.some(part =>
              part.type === "tool-invocation" && part.toolInvocation.state === "result" && part.toolInvocation.toolName === "read_message_file"));
            if (readFile) throw new WorkbenchRuntimeError("WORKBENCH_FILE_CONTEXT_LIMIT", "本轮附件正文超出可用上下文。请指定部分段落分轮处理。");
            throw new WorkbenchRuntimeError("WORKBENCH_CONTEXT_LIMIT", "本轮整理后仍无法继续，已产生的结果保留。");
          }
          run.begin(phase, next.cost, reserve);
          if (next.messages !== messages) return { messages: next.messages };
        } catch (error) { budgetError = error instanceof Error ? error : new Error("预算无效"); abort(budgetError.message); }
      } } satisfies Processor);
      const context = await prepareWorkbenchContext(input, { contextWindow, outputReserveTokens: outputTokens, toolTokens: toolCost + imageTokens, imageCount: images.length }, (previous, messages, signal, summaryOptions) => summarizeBuilderHistory({ resolver, modelId: input.modelId, sessionId: input.sessionId, previous, messages, signal, ...summaryOptions, compactWorkbench: true, secrets, processors: [guard("summary")], onUsage: usage => run.complete("summary", usage) }), signal, sourceRunId ? workbenchReplayInstructions(sourceRunId) : attachmentTrial ? workbenchAttachmentTrialInstructions(attachmentTrial) : undefined);
      if (replay && "reply" in replay) {
        signal.throwIfAborted();
        const progress = run.snapshot();
        emit({ type: "progress", progress });
        emit({ type: "text", delta: replay.reply });
        return { text: replay.reply, progress, memory: context.memory, contextSnapshot: context.snapshot };
      }
      const command: AgentExecutionContext = { agentId: `orbit-workbench-${input.turnId}`, agentVersion: "1.0.0", modelId: input.modelId,
        sessionId: input.sessionId, resourceId: `workbench:${input.sessionId}`, threadId: `workbench:${input.sessionId}:${input.turnId}`,
        skillBindings: [], requestContext: { ownerId: "local-workbench" }, policy: { allowedToolIds: Object.keys(tools), allowedSkillIds: [] }, memory: false,
        messages: context.messages };

      const resolution = await resolver.resolve(command, { mastraResourceId: command.resourceId, mastraThreadId: command.threadId });
      const started = Date.now(), redactor = new BuilderTextRedactor(secrets.filter(Boolean));
      // 按产品回执结束已启动的后台运行及需要用户处理的流程操作。
      const output = await resolution.executor.stream(command.messages, { ...resolution.executionOptions, images, activeTools, delegation: designDelegation.delegation, maxSteps: replay ? 1 : limits.maxSteps, stopWhen: () => launchReply !== undefined || savedWorkflowReview !== undefined || workflowPendingReply !== undefined || workflowActionError !== undefined || failedReads.size > 0, inputProcessors: [guard("generation"), designDelegation.inputProcessor], modelSettings: { maxOutputTokens: outputTokens, maxRetries: 0 }, runId: randomUUID(), abortSignal: signal });
      const completion = Promise.allSettled([output.text, output.finishReason, output.totalUsage]);
      let chars = 0;
      for await (const chunk of output.fullStream) {
        signal.throwIfAborted();
        if (["tool-error", "tool-call-input-error"].includes(chunk.type)) { rejectedTool = true; const name = String(chunk.payload?.toolName ?? "unknown"); if (/^[a-zA-Z0-9_.-]{1,80}$/.test(name)) rejectedNames.add(name); }
        if (chunk.type === "tool-call" && !registeredTools.has(String(chunk.payload?.toolName))) { rejectedTool = true; const name = String(chunk.payload?.toolName ?? "unknown"); rejectedNames.add(`unauthorized-${/^[a-zA-Z0-9_.-]{1,80}$/.test(name) ? name : "unknown"}`); }
        const toolResult = chunk.payload?.result;
        if (chunk.type === "tool-result" && (chunk.payload?.isError === true || toolResult && typeof toolResult === "object" && (
          "error" in toolResult && toolResult.error === true || "status" in toolResult && toolResult.status !== "succeeded"
        ))) {
          const tool = chunk.payload?.toolName;
          if (typeof tool !== "string" || !failedReads.has(tool)) {
            rejectedTool = true;
            if (typeof tool === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(tool)) rejectedNames.add(`result-${tool}`);
          }
        }
        if (chunk.type === "step-finish") { const result = chunk.payload?.output; run.complete("generation", result && typeof result === "object" && "usage" in result ? result.usage : undefined); }
        if (chunk.type === "text-delta" && typeof chunk.payload?.text === "string") {
          chars += chunk.payload.text.length;
          if (chars > limits.maxOutputChars) throw new WorkbenchRuntimeError("WORKBENCH_OUTPUT_LIMIT", "主助手回复超过长度限制。");
          // 已限定目标的启动回合只展示核对后的回执。
          if (!replay && !attachmentTrial) { const delta = redactor.push(chunk.payload.text); if (delta) emit({ type: "text", delta }); }
        }
      }
      const [text, finish, usage] = await completion;
      signal.throwIfAborted();
      if (workflowActionError) throw workflowActionError;
      if (budgetError) throw budgetError;
      if (rejectedTool) throw new WorkbenchRuntimeError("WORKBENCH_TOOL_FAILED", `本轮包含未完成的工具调用${delegationError ? `（${delegationError}）` : ""}${rejectedNames.size ? `：${[...rejectedNames].join("、")}` : ""}，请核对操作记录。`);
      const receipt = [launchReply ?? "",
        workflowPendingReply === undefined ? "" : ["尚未保存可审阅的 Workflow 方案。", workflowPendingReply].filter(Boolean).join("\n\n"),
        savedWorkflowReview ?? "",
        ...[...failedReads].map(([tool, message]) => `查询 ${tool} 未完成${message}`)].filter(Boolean).join("\n\n");
      if (!receipt && (text.status !== "fulfilled" || finish.status !== "fulfilled" || output.error || output.tripwire
        || ["error", "length"].includes(finish.value ?? "") || !replay && (!text.value.trim() || finish.value === "tool-calls"))) {
        throw new WorkbenchRuntimeError("WORKBENCH_MODEL_FAILED", "主助手未完整完成本轮，请查询已产生的操作和资源。");
      }
      if (usage.status === "fulfilled") await resolution.finalizeUsage(usage.value, Date.now() - started);
      const tail = redactor.push("", true); if (tail) emit({ type: "text", delta: tail });
      const reply = receipt || (replay ? "本轮未收到 Workflow 复跑的启动回执。请在右栏核对操作记录。"
        : attachmentTrial ? "本轮未收到 Workflow 试跑的启动回执。请在右栏核对操作记录。" : text.status === "fulfilled" ? text.value : "");
      const finalText = String(redactMastraBoundaryValue(reply, secrets));
      if (receipt || replay || attachmentTrial) emit({ type: "text", delta: finalText });
      return { text: finalText, progress: run.snapshot(), memory: context.memory, contextSnapshot: context.snapshot };
    } catch (error) {
      if (timeout.signal.aborted) throw new WorkbenchRuntimeError("WORKBENCH_TIMEOUT", "本轮主助手执行超时，已产生资源保留。");
      if (error instanceof WorkbenchRuntimeError) throw error;
      if (error instanceof ModelPolicyRejection) {
        if (error.reason === "budget") throw new WorkbenchRuntimeError("WORKBENCH_MODEL_BUDGET", "运行服务的模型用量已达到预算，请检查模型预算配置。");
        throw new WorkbenchRuntimeError("WORKBENCH_MODEL_UNAVAILABLE", "模型策略无法使用指定的规划模型，请检查模型配置。");
      }
      if (error instanceof Error && /^(设计记忆|设计摘要|搭建历史|主会话历史|上下文预算|当前方案、Skill)/.test(error.message)) throw new WorkbenchRuntimeError("WORKBENCH_CONTEXT_FAILED", error.message.slice(0, 380));
      if (error instanceof BuilderRuntimeError) throw new WorkbenchRuntimeError(error.code === "BUILDER_CONTEXT_FAILED" ? "WORKBENCH_CONTEXT_FAILED" : "WORKBENCH_CONTEXT_LIMIT", error.code === "BUILDER_CONTEXT_FAILED" ? error.message : "主会话历史归纳未完成，原文与已产生资源保留。");
      throw new WorkbenchRuntimeError("WORKBENCH_MODEL_FAILED", "主助手执行失败，请检查规划模型与产品服务。");
    } finally { clearTimeout(timer); for (const id of registered) this.options.mastra.removeAgent(id); }
  }
}
