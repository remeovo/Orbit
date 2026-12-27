import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { associateWorkflowRun, currentServiceTenant, logWorkflowRunResult, matchesServiceTenant, recordWorkflowCompletion, serviceTenantOwner } from "@orbit/service-auth";
import {
  RuntimePortError,
  EVALUATION_AGENT_NODE,
  missingEvaluationToolFixture,
  parseEvaluationToolFixtures,
  parseEvaluationFollowUps,
  type CancelWorkflowRunCommand,
  type ResumeWorkflowRunCommand,
  type StartWorkflowRunCommand,
  type WorkflowRuntimeCapabilities,
  type WorkflowRuntimeEventQuery,
  type WorkflowRuntimePort,
} from "@orbit/runtime-contracts";
import {
  assertWorkflowDefinitionBudget,
  assertWorkflowOutputBudget,
  isWorkflowOutputLimitError,
  WORKFLOW_OUTPUT_LIMITS,
  WORKFLOW_TOOL_RECONCILIATION_REQUIRED,
  assertWorkflowInputBudget,
  assertWorkflowJsonBudget,
  WORKFLOW_PAYLOAD_LIMITS,
  DEFAULT_WORKFLOW_STAGE_E_CAPABILITIES,
  isTerminalWorkflowRunStatus,
  isWorkflowVersion,
  normalizeWorkflowStageECapabilities,
  projectWorkflowRuntimeEvents,
  requiredWorkflowStageECapabilities,
  stableSerialize,
  validateWorkflowJsonSchema,
  type AgentVersion,
  type StartNodeConfig,
  type WorkflowIR,
  type WorkflowRunSnapshot,
  type WorkflowRuntimeEvent,
  type WorkflowStageECapabilityRegistry,
  type WorkflowWaitingMetadata,
  isTerminalWorkflowNodeStatus,
} from "@orbit/workflow-core";
import type { TracingOptions } from "@mastra/core/observability";
import { RequestContext } from "@mastra/core/request-context";
import { getWorkflowSuspendedSteps, type AnyWorkflow, type OutputWriter } from "@mastra/core/workflows";
import { assertWorkflowValueType } from "../../workflows/context.js";
import { compileWorkflowForRuntime } from "../../workflows/compiler-adapter.js";
import { AsyncEventQueue } from "./async-event-queue.js";
import { OrbitRuntimeEventJournal } from "../storage/event-journal.js";
import { MastraAgentRunRepository } from "../storage/agent-run-repository.js";
import { MastraRunMappingRepository } from "../storage/run-mapping-repository.js";
import {
  MastraWorkflowRunRepository,
  type StoredMastraWorkflowRun,
} from "../storage/workflow-run-repository.js";
import {
  MASTRA_WORKFLOW_ADAPTER_VERSION,
  MastraWorkflowCompilerAdapter,
} from "../workflows/compiler-adapter.js";
import { deriveChildAgentRunId } from "../workflows/agent-node-executor.js";
import { awaitingWorkflowRecovery, canAutoResumeInterruptedWorkflow, controlsWorkflowModelFailure, recoverableAgentCheckpoint, WORKFLOW_RECOVERY_ATTEMPT } from "../workflows/workflow-recovery.js";
import { awaitingParallelRecovery, recoverableParallelBranches } from "../workflows/parallel-recovery.js";
import { WORKFLOW_PARALLEL_RECOVERY, type ParallelRecoveryPlan } from "../workflows/parallel-recovery-context.js";
import { awaitingArchiveReconciliation, recoverableArchiveCheckpoint, type WorkflowArchive } from "../workflows/workflow-archive.js";
import { WORKFLOW_MODEL_FAILURE_CONTROL } from "../models/provider-failure.js";
import { recordWorkflowTrace, type WorkflowTraceLocation } from "../workflows/workflow-traces.js";
import { createMastraWorkflowFrame } from "../workflows/frame.js";
import {
  cancelledWorkflowSnapshot,
  mapMastraWorkflowResult,
  safeWorkflowRequestContext,
  type NativeWorkflowResult,
} from "./workflow-result-mapper.js";
import { MastraWorkflowEventMapper } from "./workflow-event-mapper.js";
import { assertTenantWorkflowIsolated } from "../workflows/tenant-execution-policy.js";
import { workflowOutputFailure } from "./workflow-output-failure.js";

type NativeRun = Awaited<ReturnType<AnyWorkflow["createRun"]>>;

type AdapterOptions = {
  tenantModelsEnabled?: boolean;
  localRecovery?: boolean;
  langfuse?: WorkflowTraceLocation;
  workflowArchive?: WorkflowArchive;
  compiler: MastraWorkflowCompilerAdapter;
  root?: string;
  persistenceEnabled?: boolean;
  productRunId?: () => string;
  nativeRunId?: () => string;
  runMappings?: MastraRunMappingRepository;
  journal?: OrbitRuntimeEventJournal;
  runs?: MastraWorkflowRunRepository;
  stageECapabilities?: Partial<WorkflowStageECapabilityRegistry>;
};

type ActiveWorkflowRun = {
  native: NativeRun;
  completion: Promise<WorkflowRunSnapshot>;
  cancelRequested: boolean;
  interruptDecision?: {
    interruptId: string;
    idempotencyKey: string;
    decisionHash: string;
  };
};

type NativeEventObserver = {
  close(): Promise<void>;
};

function approvalSuspendPayload(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind === "approval") return record;
  return Object.values(record).find((item): item is Record<string, unknown> => (
    Boolean(item) && typeof item === "object" && !Array.isArray(item)
    && (item as Record<string, unknown>).kind === "approval"
  ));
}

function waitingMetadataFromPayload(value: unknown): WorkflowWaitingMetadata | undefined {
  const payload = approvalSuspendPayload(value);
  if (
    !payload
    || typeof payload.interruptId !== "string"
    || typeof payload.approvalRequestId !== "string"
    || typeof payload.deadline !== "number"
    || !Array.isArray(payload.displayFields)
    || !payload.decisionSchema
    || typeof payload.decisionSchema !== "object"
    || Array.isArray(payload.decisionSchema)
  ) return undefined;
  return {
    kind: "approval",
    interruptId: payload.interruptId,
    approvalRequestId: payload.approvalRequestId,
    deadline: payload.deadline,
    displayFields: payload.displayFields as WorkflowWaitingMetadata["displayFields"],
    decisionSchema: payload.decisionSchema as WorkflowWaitingMetadata["decisionSchema"],
  };
}

/** 将 Mastra Workflow 执行、snapshot 和 stream journal 翻译为 WorkflowRuntimePort。 */
export class MastraWorkflowRuntimeAdapter implements WorkflowRuntimePort {
  private readonly compiler: MastraWorkflowCompilerAdapter;
  private readonly productRunId: () => string;
  private readonly nativeRunId: () => string;
  private readonly runMappings: MastraRunMappingRepository;
  private readonly journal: OrbitRuntimeEventJournal;
  private readonly runs: MastraWorkflowRunRepository;
  private readonly agentRuns: MastraAgentRunRepository;
  private readonly localRecovery: boolean;
  private readonly langfuse?: WorkflowTraceLocation;
  private readonly workflowArchive?: WorkflowArchive;
  private readonly stageECapabilities: WorkflowStageECapabilityRegistry;
  private readonly tenantModelsEnabled: boolean;
  private readonly active = new Map<string, ActiveWorkflowRun>();
  private readonly controlQueues = new Map<string, Promise<void>>();
  private readonly starting = new Set<Promise<WorkflowRunSnapshot>>();
  private draining = false;

  constructor(options: AdapterOptions) {
    this.localRecovery = options.localRecovery === true;
    this.langfuse = options.langfuse;
    this.workflowArchive = options.workflowArchive;
    this.tenantModelsEnabled = options.tenantModelsEnabled === true;
    this.compiler = options.compiler;
    this.productRunId = options.productRunId ?? randomUUID;
    this.nativeRunId = options.nativeRunId ?? randomUUID;
    const repositoryOptions = { root: options.root, persistenceEnabled: options.persistenceEnabled };
    this.runMappings = options.runMappings ?? new MastraRunMappingRepository(repositoryOptions);
    this.journal = options.journal ?? new OrbitRuntimeEventJournal(repositoryOptions);
    this.runs = options.runs ?? new MastraWorkflowRunRepository(repositoryOptions);
    this.agentRuns = new MastraAgentRunRepository(repositoryOptions);
    this.stageECapabilities = options.stageECapabilities
      ? normalizeWorkflowStageECapabilities(options.stageECapabilities)
      : DEFAULT_WORKFLOW_STAGE_E_CAPABILITIES;
  }

  capabilities(): Promise<WorkflowRuntimeCapabilities> {
    return Promise.resolve({
      start: true,
      query: true,
      cancel: true,
      events: true,
      eventReplay: true,
      resume: true,
      snapshots: true,
      restartRecovery: true,
      stageE: this.stageECapabilities,
    });
  }

  /** 取得目录独占锁后，在接收请求前收敛上个进程留下的运行。 */
  async recoverInterruptedRuns(scope: "organization" | "local" = "organization", autoResume = false): Promise<void> {
    for await (const record of this.runs.listInterruptedCandidates(scope)) {
      const projected = await this.projectSnapshot(record.snapshot);
      if (isTerminalWorkflowRunStatus(projected.status)) {
        await this.finishRecord(record, projected);
        continue;
      }
      const [unconfirmed] = Object.values(record.pendingToolWrites ?? {});
      const mapping = await this.runMappings.get("workflow", projected.id);
      if (scope === "local" && this.workflowArchive && record.archiveWrite && mapping?.mastraRunId === record.nativeRunId) {
        const checkpoint = await recoverableArchiveCheckpoint(record, this.compiler.compile(record.ir, record));
        if (checkpoint) {
          await this.finishSnapshot(record, awaitingArchiveReconciliation(projected, checkpoint.write.nodeId), this.eventMapper(record), projected);
          continue;
        }
      }
      if (!unconfirmed && mapping?.mastraRunId === record.nativeRunId) {
        const compiled = this.compiler.compile(record.ir, record);
        if (scope === "local" && this.localRecovery) {
          const checkpoint = await recoverableAgentCheckpoint(record, compiled, projected);
          if (checkpoint) {
            const previous = projected.waiting?.recovery;
            if (previous?.id !== undefined && previous.id !== record.recoveryClaim?.id) {
              // 上次崩溃发生在写入恢复事件与更新产品快照之间。
              await this.finishRecord(record, projected);
            } else {
              const mapped = checkpoint.kind
                ? { ...projected, nodeRuns: { ...projected.nodeRuns, [checkpoint.nodeId]: {
                  ...projected.nodeRuns[checkpoint.nodeId]!, status: "failed" as const,
                } } } : projected;
              const waiting = await this.finishSnapshot(record, awaitingWorkflowRecovery(mapped, checkpoint), this.eventMapper(record), projected);
              if (autoResume && waiting.waiting?.recovery && canAutoResumeInterruptedWorkflow(record, checkpoint)) {
                await this.recover({ runId: waiting.id, recoveryId: waiting.waiting.recovery.id });
              }
            }
            continue;
          }
        }
        const state = await compiled.workflow.getWorkflowRunById(record.nativeRunId, { withNestedWorkflows: true });
        const suspended = state && getWorkflowSuspendedSteps(state)[0];
        const waiting = waitingMetadataFromPayload(suspended ? suspended.suspendPayload : undefined);
        const nodeId = suspended && suspended.path.at(-1);
        if (state?.status === "suspended" && waiting && nodeId && record.ir.nodes.some((node) => node.id === nodeId)) {
          await this.finishSnapshot(record, { ...projected, status: "waiting",
            waiting: { nodeId, reason: "Human approval pending", waiting } }, this.eventMapper(record));
          continue;
        }
      }
      const now = Date.now();
      const error = unconfirmed ? {
        code: WORKFLOW_TOOL_RECONCILIATION_REQUIRED,
        message: `工具 ${unconfirmed.toolId} 的写入结果待核对。请检查外部记录，按原运行复跑已停用。`,
        nodeId: unconfirmed.nodeId,
        details: { toolId: unconfirmed.toolId },
      } : { code: "WORKFLOW_RUN_INTERRUPTED", message: "Agent 在运行结束前退出，执行已中断。" };
      await this.finishSnapshot(record, {
        ...projected,
        status: "failed",
        error,
        waiting: undefined,
        finishedAt: now,
        nodeRuns: Object.fromEntries(Object.entries(projected.nodeRuns).map(([id, node]) => [
          id, isTerminalWorkflowNodeStatus(node.status) ? node : {
            ...node, status: node.status === "pending" ? "skipped" : "failed", finishedAt: now,
          },
        ])),
      }, this.eventMapper(record));
    }
  }

  async start(command: StartWorkflowRunCommand): Promise<WorkflowRunSnapshot> {
    this.assertAcceptingCommands();
    const started = this.startRun(command);
    this.starting.add(started);
    try { return await started; }
    finally { this.starting.delete(started); }
  }

  /** 停机先停止接受工作流命令，留出短暂时间持久化已接受的执行。 */
  async beforeApplicationShutdown(): Promise<void> {
    this.draining = true;
    const timeout = new AbortController();
    const settled = async () => {
      await Promise.allSettled([...this.starting, ...this.controlQueues.values()]);
      await Promise.allSettled([...this.active.values()].map(({ completion }) => completion));
    };
    try { await Promise.race([settled(), delay(3_000, undefined, { signal: timeout.signal })]); }
    finally { timeout.abort(); }
  }

  private assertAcceptingCommands(): void {
    if (this.draining) throw new RuntimePortError("RUNTIME_DRAINING", "Agent 正在停机，请稍后重试。");
  }

  private async startRun(command: StartWorkflowRunCommand): Promise<WorkflowRunSnapshot> {
    assertWorkflowJsonBudget(command, WORKFLOW_PAYLOAD_LIMITS.commandBytes);
    assertWorkflowInputBudget(command.inputs);
    assertWorkflowInputBudget(command.nodeInputs);
    const tenant = currentServiceTenant();
    if (tenant) {
      // 身份只来自已验证的服务上下文，覆盖调用方提交的执行归属。
      command = { ...command, requestContext: {
        ...command.requestContext, ownerId: serviceTenantOwner(tenant), tenantId: tenant.tenantId,
      } };
    }
    this.assertMode(command);
    const followUps = command.evaluationFollowUps === undefined ? undefined : parseEvaluationFollowUps(command.evaluationFollowUps);
    const fixtures = command.evaluationToolFixtures === undefined ? (followUps ? [] : undefined) : parseEvaluationToolFixtures(command.evaluationToolFixtures);
    if (fixtures !== undefined) {
      const [version] = command.agentDependencies ?? [];
      const agents = command.workflow.nodes.filter(node => node.type === "agent");
      if (tenant || command.mode !== "draft" || isWorkflowVersion(command.workflow) || command.workflowDependencies?.length
          || !version || command.agentDependencies?.length !== 1 || command.workflow.id !== `agent-test-${version.agentProfileId}`
          || agents.length !== 1 || agents[0].id !== EVALUATION_AGENT_NODE
          || command.workflow.nodes.some(node => node.kind !== "builtin" || !["start", "agent", "end"].includes(node.type))
          || missingEvaluationToolFixture(version.toolPolicy.allowedToolIds, fixtures)) {
        throw new RuntimePortError("RUNTIME_INPUT_INVALID", "多轮对话与工具夹具仅可用于授权已完整覆盖的本地 Agent 评测。");
      }
    }
    this.assertStageECapabilities(command);
    const ir = this.compileCommand(command);
    if (tenant) assertTenantWorkflowIsolated(ir, this.tenantModelsEnabled);
    this.assertCommand(command, ir);
    const productRunId = command.runId ?? this.productRunId();
    const nativeRunId = this.nativeRunId();
    const compiled = this.compiler.compile(ir, { targetNodeId: command.targetNodeId });
    const now = Date.now();
    const { snapshot, tracingOptions } = recordWorkflowTrace(this.initialSnapshot(productRunId, nativeRunId, command, ir, now),
      tenant ? undefined : this.langfuse, "start");
    const record: StoredMastraWorkflowRun = {
      snapshot,
      nativeRunId,
      runtimeWorkflowId: compiled.runtimeWorkflowId,
      ir,
      agentDependencies: command.agentDependencies?.map((version) => structuredClone(version)),
      targetNodeId: command.targetNodeId,
      nodeInputs: command.nodeInputs,
      ownerId: typeof command.requestContext?.ownerId === "string" ? command.requestContext.ownerId : undefined,
      ...(tenant ? { tenant: { ...tenant } } : {}),
    };
    // 原子预留容量后才创建原生运行和映射；配额拒绝不能留下运行产物。
    await this.runs.create(record);
    let native: NativeRun;
    let bound = false;
    try {
      native = await compiled.workflow.createRun({ runId: nativeRunId });
      await this.runMappings.bind({
        domain: "workflow", productRunId, mastraRunId: nativeRunId, adapterVersion: MASTRA_WORKFLOW_ADAPTER_VERSION,
      });
      bound = true;
      await this.journal.appendWorkflow(productRunId, { type: "run.status", status: "running" });
    } catch (error) {
      if (bound) await this.runMappings.remove("workflow", productRunId);
      await this.runs.discardUnstarted(productRunId, nativeRunId);
      throw error;
    }
    const completion = this.executeStart(record, native, tracingOptions, {
      ...safeWorkflowRequestContext(command.requestContext),
      ...(fixtures === undefined && this.localRecovery && controlsWorkflowModelFailure(record) ? { [WORKFLOW_MODEL_FAILURE_CONTROL]: true } : {}),
      ...(fixtures === undefined ? {} : { __evaluationToolFixtures: fixtures }),
      ...(followUps ? { __evaluationFollowUps: followUps } : {}),
      ...(record.agentDependencies?.length ? { __workflowAgentVersions: record.agentDependencies } : {}),
    });
    associateWorkflowRun(productRunId);
    this.active.set(productRunId, { native, completion, cancelRequested: false });
    void completion.catch(() => undefined);
    return snapshot;
  }

  async get(runId: string): Promise<WorkflowRunSnapshot | null> {
    await this.cleanupExpiredTechnicalState();
    const record = await this.runs.get(runId);
    if (!record || !matchesServiceTenant(record.tenant)) return null;
    associateWorkflowRun(record.snapshot.id);
    // 关闭执行开关后仍允许读取本组织历史；不因此恢复任何执行能力。
    if (record.tenant) assertTenantWorkflowIsolated(record.ir, true);
    const snapshot = await this.enrichWaitingSnapshot(record, record.snapshot);
    if (snapshot !== record.snapshot) await this.runs.update({ ...record, snapshot });
    if (
      !this.draining && snapshot.status === "waiting"
      && snapshot.waiting?.waiting?.kind === "approval"
      && snapshot.waiting.waiting.deadline <= Date.now()
    ) {
      return this.expireWaitingRun({ ...record, snapshot }, snapshot);
    }
    return this.projectSnapshot(snapshot);
  }

  async cancel(command: CancelWorkflowRunCommand): Promise<WorkflowRunSnapshot> {
    const setup = await this.withRunControl(command.runId, async () => {
      this.assertAcceptingCommands();
      const record = await this.requireRecord(command.runId);
      if (record.snapshot.status === "cancelled" && record.tenant) {
        return { completion: this.projectSnapshot(record.snapshot) };
      }
      if (isTerminalWorkflowRunStatus(record.snapshot.status)) {
        throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", `Workflow run ${command.runId} 已处于终态。`);
      }
      const active = this.active.get(command.runId);
      if (active && record.snapshot.waiting?.recovery) await active.completion;
      if (active && !record.snapshot.waiting?.recovery) {
        active.cancelRequested = true;
        await active.native.cancel();
        return { completion: active.completion };
      }
      if (!record.snapshot.waiting?.recovery) {
        const native = await this.restoreNativeRun(record, true);
        await native.cancel();
      }
      const cancelled = cancelledWorkflowSnapshot(record.snapshot);
      const projected = await this.finishSnapshot(record, cancelled, this.eventMapper(record));
      return { completion: Promise.resolve(projected) };
    });
    return setup.completion;
  }

  events(query: WorkflowRuntimeEventQuery): AsyncIterable<WorkflowRuntimeEvent> {
    return this.observeAfterMaintenance(query.runId, query.sinceId ?? 0, query.signal);
  }

  async resume(command: ResumeWorkflowRunCommand): Promise<WorkflowRunSnapshot> {
    assertWorkflowJsonBudget(command, WORKFLOW_PAYLOAD_LIMITS.commandBytes);
    assertWorkflowInputBudget(command.resumeData);
    const setup = await this.withRunControl(command.runId, async () => {
      this.assertAcceptingCommands();
      const record = await this.requireRecord(command.runId);
      const decision = this.interruptDecision(command);
      const active = this.active.get(command.runId);
      if (active) {
        if (decision && stableSerialize(active.interruptDecision) === stableSerialize(decision)) {
          return { completion: active.completion };
        }
        throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", `Workflow run ${command.runId} 正在处理其他控制命令。`);
      }
      if (isTerminalWorkflowRunStatus(record.snapshot.status)) {
        if (decision && this.matchesReceipt(record, decision)) {
          return { completion: Promise.resolve(await this.projectSnapshot(record.snapshot)) };
        }
        throw new RuntimePortError(
          "RUNTIME_TERMINAL_CONFLICT",
          `Workflow run ${command.runId} 当前状态 ${record.snapshot.status} 不可恢复。`,
        );
      }
      if (record.snapshot.status !== "waiting" || record.snapshot.waiting?.recovery) {
        throw new RuntimePortError(
          "RUNTIME_TERMINAL_CONFLICT",
          `Workflow run ${command.runId} 当前状态 ${record.snapshot.status} 不可恢复。`,
        );
      }
      const productStepId = command.stepId ?? record.snapshot.waiting?.nodeId;
      const resumeStep = await this.nativeResumeStep(record, productStepId);
      const effectiveResumeData = await this.assertInterruptResume(record, command, resumeStep, productStepId);
      const receipt = this.interruptDecision(command);
      if (receipt) {
        const claim = await this.runs.claimInterruptDecision({ runId: command.runId, ...receipt });
        if (claim === "conflict") {
          throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", "Human Approval 决定与已登记的 run-scoped 幂等回执冲突。");
        }
        const currentActive = this.active.get(command.runId);
        if (currentActive) return { completion: currentActive.completion };
      }
      const claimedRecord = receipt ? await this.requireRecord(command.runId) : record;
      const native = await this.restoreNativeRun(claimedRecord);
      const { snapshot, tracingOptions } = recordWorkflowTrace({ ...claimedRecord.snapshot, status: "running", finishedAt: undefined },
        claimedRecord.tenant ? undefined : this.langfuse, "approval");
      const runningRecord: StoredMastraWorkflowRun = { ...claimedRecord, snapshot };
      await this.runs.update(runningRecord);
      await this.journal.appendWorkflow(command.runId, { type: "run.status", status: "running" });
      const effectiveCommand: ResumeWorkflowRunCommand = {
        ...command,
        stepId: productStepId,
        resumeData: effectiveResumeData,
      };
      const completion = this.executeResume(runningRecord, native, effectiveCommand, resumeStep, tracingOptions);
      this.active.set(command.runId, {
        native,
        completion,
        cancelRequested: false,
        ...(receipt ? { interruptDecision: receipt } : {}),
      });
      void completion.catch(() => undefined);
      return { completion };
    });
    return setup.completion;
  }

  /** 以原工作流和原 Mastra run 恢复一个已经核实的本地检查点。 */
  async recover({ runId, recoveryId }: { runId: string; recoveryId: string }): Promise<WorkflowRunSnapshot> {
    return this.withRunControl(runId, async () => {
      this.assertAcceptingCommands();
      if (!this.localRecovery || currentServiceTenant()) {
        throw new RuntimePortError("RUNTIME_NOT_FOUND", "Workflow 故障恢复只在本地 Runtime 开放。");
      }
      const record = await this.requireRecord(runId);
      associateWorkflowRun(runId);
      const current = await this.projectSnapshot(record.snapshot);
      if (record.recoveryClaim?.id === recoveryId) return current;
      if (current.status !== "waiting" || current.waiting?.recovery?.id !== recoveryId) {
        throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", "该恢复请求已失效，请刷新运行状态。");
      }
      await this.active.get(runId)?.completion;
      const compiled = this.compiler.compile(record.ir, record);
      const mapping = await this.runMappings.get("workflow", runId);
      const recovery = current.waiting.recovery;
      const matchesRun = mapping?.mastraRunId === record.nativeRunId;
      if (recovery.kind === "tool-reconciliation") {
        const checkpoint = matchesRun && this.workflowArchive ? await recoverableArchiveCheckpoint(record, compiled) : undefined;
        if (!this.workflowArchive || !checkpoint || checkpoint.write.nodeId !== current.waiting.nodeId) {
          throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", "原归档步骤的检查点缺失或不匹配，无法继续。", { reason: "checkpoint" });
        }
        const claim = { id: recoveryId, nodeId: checkpoint.write.nodeId, attempt: (current.nodeRuns[checkpoint.write.nodeId]?.attempt ?? 1) + 1 };
        const reason = await this.workflowArchive.reconcile(record, checkpoint.write);
        if (reason) return this.finishSnapshot({ ...record, recoveryClaim: claim },
          awaitingArchiveReconciliation(current, checkpoint.write.nodeId, reason), this.eventMapper(record), current);
        const native = await compiled.workflow.createRun({ runId: record.nativeRunId });
        return this.startRecovery(record, current, native, claim, checkpoint.failed ? checkpoint.write.nodeId : undefined);
      }
      if (recovery.kind === "failed-branches") {
        const checkpoint = matchesRun ? await recoverableParallelBranches(record, compiled, current) : undefined;
        if (!checkpoint || checkpoint.plan.nodeId !== current.waiting.nodeId
          || stableSerialize(checkpoint.failedBranchIds) !== stableSerialize(recovery.branchIds)) {
          throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", "原运行的并行检查点缺失或不匹配，无法继续。", { reason: "checkpoint" });
        }
        const native = await compiled.workflow.createRun({ runId: record.nativeRunId });
        return this.startRecovery(record, current, native, { id: recoveryId, nodeId: checkpoint.plan.nodeId, attempt: 1 }, checkpoint.nativeStep, checkpoint.plan);
      }
      const checkpoint = matchesRun ? await recoverableAgentCheckpoint(record, compiled, current) : undefined;
      if (!checkpoint || checkpoint.nodeId !== current.waiting.nodeId || checkpoint.kind !== current.waiting.recovery.kind) {
        throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", "原运行的检查点缺失或不匹配，无法继续。", { reason: "checkpoint" });
      }
      if (checkpoint.kind === "model-retry" && checkpoint.retryAt !== undefined && checkpoint.retryAt > Date.now()) {
        throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", "模型供应商要求等待后再试。", { reason: "model-retry-cooldown" });
      }
      const { nodeId } = checkpoint;
      const last = record.recoveryClaim;
      const previousAttempt = Math.max(1, current.nodeRuns[nodeId]?.attempt ?? 0, last?.nodeId === nodeId ? last.attempt : 0);
      const childRunId = deriveChildAgentRunId(runId, nodeId, previousAttempt);
      const child = await this.agentRuns.get(childRunId);
      const abandoned = child?.status === "running" || child?.status === "queued";
      const retryFailed = checkpoint.kind === "model-retry"
        || (Boolean(record.confirmedToolWrites?.length) && (child?.status === "failed" || child?.status === "cancelled"));
      const native = await compiled.workflow.createRun({ runId: record.nativeRunId });
      if (abandoned) await this.journal.appendWorkflow(runId, { type: "node.status", nodeId, childRunId,
        status: "failed", attempt: previousAttempt, error: { code: "WORKFLOW_AGENT_ATTEMPT_INTERRUPTED", message: "本次尝试随执行进程退出而中断。" } });
      return this.startRecovery(record, current, native, { id: recoveryId, nodeId, attempt: previousAttempt + (abandoned || retryFailed ? 1 : 0) },
        checkpoint.kind ? nodeId : undefined);
    });
  }

  private async startRecovery(record: StoredMastraWorkflowRun, current: WorkflowRunSnapshot, native: NativeRun,
    claim: NonNullable<StoredMastraWorkflowRun["recoveryClaim"]>, step?: string, parallel?: ParallelRecoveryPlan) {
    const runId = current.id;
    const { snapshot, tracingOptions } = recordWorkflowTrace({ ...current, status: "running", waiting: undefined }, this.langfuse,
      "recovery", claim.id);
    const runningRecord = { ...record, snapshot, recoveryClaim: claim };
    // 同一恢复令牌只能启动一次，即使 HTTP 回执丢失。
    await this.runs.update(runningRecord);
    try { await this.journal.appendWorkflow(runId, { type: "run.status", status: "running" }); }
    catch (error) {
      await this.runs.update(record);
      throw error;
    }
    const completion = this.executeRestart(runningRecord, native, tracingOptions, step, parallel);
    this.active.set(runId, { native, completion, cancelRequested: false });
    void completion.catch(() => undefined);
    return snapshot;
  }

  private executeRestart(record: StoredMastraWorkflowRun, native: NativeRun, tracingOptions: TracingOptions, failedStep?: string, parallel?: ParallelRecoveryPlan): Promise<WorkflowRunSnapshot> {
    const requestContext = new RequestContext();
    if (parallel) requestContext.set(WORKFLOW_PARALLEL_RECOVERY, parallel);
    else requestContext.set(WORKFLOW_RECOVERY_ATTEMPT, record.recoveryClaim);
    return this.executeNative(record, native, outputWriter => {
      const options = { requestContext, outputWriter, tracingOptions };
      return failedStep ? native.timeTravel({ ...options, step: [failedStep] }) : native.restart(options);
    });
  }

  private executeStart(
    record: StoredMastraWorkflowRun,
    native: NativeRun,
    tracingOptions: TracingOptions,
    requestContext: Record<string, unknown>,
  ): Promise<WorkflowRunSnapshot> {
    return this.executeNative(record, native, outputWriter => native.start({
      tracingOptions,
      inputData: createMastraWorkflowFrame({
        productRunId: record.snapshot.id,
        nativeRunId: record.nativeRunId,
        workflowVersionId: record.snapshot.versionId,
        workflowInputs: record.snapshot.inputs,
        nodeInputs: record.nodeInputs,
        targetNodeId: record.targetNodeId,
        requestContext,
      }),
      outputWriter,
    }));
  }

  private executeResume(
    record: StoredMastraWorkflowRun,
    native: NativeRun,
    command: ResumeWorkflowRunCommand,
    resumeStep: string | string[] | undefined,
    tracingOptions: TracingOptions,
  ): Promise<WorkflowRunSnapshot> {
    return this.executeNative(record, native, outputWriter => native.resume({
      tracingOptions,
      step: resumeStep,
      resumeData: command.resumeData,
      forEachIndex: command.forEachIndex,
      outputWriter,
    }));
  }

  private async executeNative(
    record: StoredMastraWorkflowRun,
    native: NativeRun,
    execute: (outputWriter: OutputWriter) => Promise<unknown>,
  ): Promise<WorkflowRunSnapshot> {
    const id = record.snapshot.id;
    const mapper = this.eventMapper(record);
    try {
      const observer = await this.observeNative(id, native, mapper);
      let result: NativeWorkflowResult;
      try {
        result = await execute(async output => {
          for (const event of mapper.mapOutput(output)) await this.journal.appendWorkflow(id, event);
        }) as NativeWorkflowResult;
      } finally { await observer.close(); }
      return await this.finishNativeResult(record, result, this.active.get(id)?.cancelRequested === true, mapper);
    } catch (error) {
      const cancelled = this.active.get(id)?.cancelRequested === true;
      return await this.finishNativeResult(record, { status: cancelled ? "canceled" : "failed", error }, cancelled, mapper);
    } finally {
      // 终态和事件持久化完成前，重复控制命令继续共享同一次执行。
      this.active.delete(id);
    }
  }

  private async finishNativeResult(
    record: StoredMastraWorkflowRun,
    result: NativeWorkflowResult,
    cancelled: boolean,
    mapper: MastraWorkflowEventMapper,
  ): Promise<WorkflowRunSnapshot> {
    try {
      if (isWorkflowOutputLimitError(result.error)) throw result.error;
      const previous = await this.projectSnapshot(record.snapshot);
      const mapped = mapMastraWorkflowResult({ ...record, snapshot: previous }, result, cancelled);
      if (isWorkflowOutputLimitError(mapped.error)) throw mapped.error;
      if (this.localRecovery && mapped.status === "succeeded" && !record.tenant && Object.values(previous.nodeInstances ?? {}).some(node => node.status === "failed")) {
        const checkpoint = await recoverableParallelBranches(record, this.compiler.compile(record.ir, record), previous);
        if (checkpoint) return await this.finishSnapshot(record, awaitingParallelRecovery(mapped, checkpoint), mapper, previous);
      }
      if (this.localRecovery && !record.tenant && !cancelled && result.status === "failed") {
        const stored = await this.runs.get(record.snapshot.id);
        if (stored?.archiveWrite && this.workflowArchive) {
          const checkpoint = await recoverableArchiveCheckpoint(stored, this.compiler.compile(record.ir, record));
          if (checkpoint) return await this.finishSnapshot(stored,
            awaitingArchiveReconciliation(mapped, checkpoint.write.nodeId), mapper, previous);
        }
        if (stored && (stored.confirmedToolWrites?.length || controlsWorkflowModelFailure(stored))) {
          const checkpoint = await recoverableAgentCheckpoint(stored, this.compiler.compile(record.ir, record), mapped);
          if (checkpoint?.kind) {
            return await this.finishSnapshot(stored, awaitingWorkflowRecovery(mapped, checkpoint), mapper, previous);
          }
        }
      }
      const snapshot = await this.enrichWaitingSnapshot(record, mapped);
      return await this.finishSnapshot(record, snapshot, mapper, previous);
    } catch (error) {
      if (!isWorkflowOutputLimitError(error)) throw error;
      return this.failOutputRun(record);
    }
  }

  private async finishSnapshot(record: StoredMastraWorkflowRun, snapshot: WorkflowRunSnapshot, mapper: MastraWorkflowEventMapper, previous = record.snapshot): Promise<WorkflowRunSnapshot> {
    try {
      snapshot = await this.preserveWriteOutcome(record, snapshot);
      assertWorkflowOutputBudget(snapshot, WORKFLOW_OUTPUT_LIMITS.snapshotBytes);
      // waiting 可恢复状态先持久化；订阅者收到 waiting 后立即审批时必须读到同一状态。
      if (!isTerminalWorkflowRunStatus(snapshot.status)) await this.finishRecord(record, snapshot);
      // 先模拟所有待写事件的最终投影，资源失败时不向订阅者提前发送成功终态。
      const events = mapper.mapSnapshotDelta(previous, snapshot);
      const history = await this.journal.listWorkflow(snapshot.id);
      const lastId = history.at(-1)?.id ?? 0;
      const candidate = projectWorkflowRuntimeEvents(snapshot, [...history, ...events.map((event, index) => ({
        ...event, id: lastId + index + 1, runId: snapshot.id, at: Date.now(),
      }))]);
      assertWorkflowOutputBudget(candidate, WORKFLOW_OUTPUT_LIMITS.snapshotBytes);
      assertWorkflowOutputBudget({ ...record, snapshot: candidate }, WORKFLOW_OUTPUT_LIMITS.recordBytes);
      for (const event of events) await this.journal.appendWorkflow(snapshot.id, event);
      const projected = await this.projectSnapshot(snapshot);
      await this.finishRecord(record, projected);
      if (isTerminalWorkflowRunStatus(projected.status)) {
        logWorkflowRunResult(projected.id, projected.status, projected.status === "failed" ? "execution_failed" : undefined);
      }
      return projected;
    } catch (error) {
      if (!isWorkflowOutputLimitError(error)) throw error;
      return this.failOutputRun(record);
    }
  }

  private async failOutputRun(record: StoredMastraWorkflowRun): Promise<WorkflowRunSnapshot> {
    const failed = await this.preserveWriteOutcome(record, workflowOutputFailure(record.snapshot));
    await this.finishRecord(record, failed);
    await this.journal.appendWorkflow(failed.id, { type: "run.status", status: "failed", error: failed.error });
    logWorkflowRunResult(failed.id, "failed", "output_limit");
    return failed;
  }

  private async preserveWriteOutcome(record: StoredMastraWorkflowRun, snapshot: WorkflowRunSnapshot): Promise<WorkflowRunSnapshot> {
    if (!this.localRecovery || record.tenant || (snapshot.status !== "failed" && snapshot.status !== "cancelled") || !snapshot.error) return snapshot;
    const stored = await this.runs.get(snapshot.id);
    const [pending] = Object.values(stored?.pendingToolWrites ?? {});
    if (pending && !isWorkflowOutputLimitError(snapshot.error)) return { ...snapshot, error: {
      code: WORKFLOW_TOOL_RECONCILIATION_REQUIRED,
      message: `工具 ${pending.toolId} 的写入结果待核对。请检查外部记录，按原运行复跑已停用。`,
      nodeId: pending.nodeId, details: { toolId: pending.toolId },
    } };
    if (!stored?.confirmedToolWrites?.length && !pending) return snapshot;
    return { ...snapshot, error: { ...snapshot.error, details: { ...snapshot.error.details, ...(pending ? { unconfirmedToolWrite: true } : { confirmedToolWrite: true }) } } };
  }

  private async finishRecord(record: StoredMastraWorkflowRun, snapshot: WorkflowRunSnapshot): Promise<void> {
    await this.runs.update({ ...record, snapshot });
    if (!isTerminalWorkflowRunStatus(record.snapshot.status) && isTerminalWorkflowRunStatus(snapshot.status)) {
      recordWorkflowCompletion(snapshot.status, snapshot.startedAt === undefined ? undefined : snapshot.startedAt - snapshot.createdAt);
    }
  }

  private async projectSnapshot(snapshot: WorkflowRunSnapshot): Promise<WorkflowRunSnapshot> {
    if (snapshot.status === "failed" && isWorkflowOutputLimitError(snapshot.error)) return snapshot;
    const projected = projectWorkflowRuntimeEvents(snapshot, await this.journal.listWorkflow(snapshot.id));
    // 等待快照先于事件保存。重启时旧事件不能覆盖新签发的恢复令牌。
    if (snapshot.status === "waiting" && snapshot.waiting?.recovery
      && !isTerminalWorkflowRunStatus(projected.status) && projected.waiting?.recovery?.id !== snapshot.waiting.recovery.id) return snapshot;
    // 早期分支审批可能只持久化了等待快照，旧 journal 没有对应的 run.waiting。
    const current = projected.status === "waiting" && snapshot.status === "waiting" && snapshot.waiting?.waiting
      && !projected.waiting?.waiting && (!projected.waiting || projected.waiting.nodeId === snapshot.waiting.nodeId)
      ? { ...projected, waiting: snapshot.waiting }
      : projected;
    assertWorkflowOutputBudget(current, WORKFLOW_OUTPUT_LIMITS.snapshotBytes);
    return current;
  }

  private eventMapper(record: StoredMastraWorkflowRun): MastraWorkflowEventMapper {
    return new MastraWorkflowEventMapper({
      deferTerminalStatus: true,
      nativeRunId: record.nativeRunId,
      ir: record.ir,
      initialEvents: [{ type: "run.status", status: "running" }],
    });
  }

  private async observeNative(
    runId: string,
    native: NativeRun,
    mapper: MastraWorkflowEventMapper,
  ): Promise<NativeEventObserver> {
    let pending = Promise.resolve();
    let closed = false;
    let failure: unknown;
    const unsubscribe = await native.watchAsync((chunk) => {
      if (failure || closed) return;
      pending = pending.then(async () => {
        if (failure) return;
        for (const event of mapper.mapChunk(chunk)) {
          // 原生完成只表示框架结束；产品终态必须等待输出/快照预算检查。
          if (event.type === "run.status" && isTerminalWorkflowRunStatus(event.status)) continue;
          await this.journal.appendWorkflow(runId, event);
        }
      }).catch(async (error) => {
        failure = error;
        if (isWorkflowOutputLimitError(error)) {
          try { await native.cancel(); } catch { /* 保留触发取消的资源错误，close 会将它上报。 */ }
        }
      });
    });
    return {
      async close() {
        if (!closed) {
          closed = true;
          unsubscribe();
        }
        await pending;
        if (failure) throw failure;
      },
    };
  }

  private initialSnapshot(
    runId: string,
    nativeRunId: string,
    command: StartWorkflowRunCommand,
    ir: WorkflowIR,
    now: number,
  ): WorkflowRunSnapshot {
    return {
      id: runId,
      workflowId: ir.source.workflowId,
      versionId: ir.source.kind === "version" ? ir.source.versionId : undefined,
      contentHash: ir.source.kind === "version" ? ir.source.contentHash : undefined,
      mode: command.mode,
      status: "running",
      createdAt: now,
      startedAt: now,
      inputs: command.inputs ?? {},
      nodeRuns: Object.fromEntries(ir.nodes.map((node) => [
        node.id,
        { nodeId: node.id, status: "pending", attempt: 0 },
      ])),
      runtimeBackend: "mastra",
      adapterVersion: command.runtimeBinding?.adapterVersion ?? MASTRA_WORKFLOW_ADAPTER_VERSION,
      nativeRunId,
      runtimeVersion: command.runtimeBinding?.runtimeVersion,
      selectionReason: command.runtimeBinding?.selectionReason,
      verifiedCapabilities: command.runtimeBinding?.verifiedCapabilities,
    };
  }

  private assertMode(command: StartWorkflowRunCommand): void {
    if (command.mode === "production" && !isWorkflowVersion(command.workflow)) {
      throw new RuntimePortError("RUNTIME_CAPABILITY_UNSUPPORTED", "production 运行必须使用不可变发布版本。");
    }
    if (command.mode === "node-test" && !command.targetNodeId) {
      throw new RuntimePortError("RUNTIME_CAPABILITY_UNSUPPORTED", "node-test 运行必须指定 targetNodeId。");
    }
  }

  private assertStageECapabilities(command: StartWorkflowRunCommand): void {
    const definitions = [command.workflow, ...(command.workflowDependencies ?? [])];
    for (const definition of definitions) assertWorkflowDefinitionBudget(definition);
    const required = new Set([
      ...requiredWorkflowStageECapabilities(definitions.flatMap((definition) => definition.nodes)),
      ...(command.requiredRuntimeCapabilities ?? []),
    ]);
    const baseCapabilities = new Set([
      "start",
      "query",
      "cancel",
      "events",
      "eventReplay",
      "resume",
      "snapshots",
      "restartRecovery",
    ]);
    const unsupported = [...required].filter((capability) => (
      !baseCapabilities.has(capability)
      && this.stageECapabilities[capability as keyof WorkflowStageECapabilityRegistry] !== true
    ));
    if (unsupported.length > 0) {
      throw new RuntimePortError(
        "RUNTIME_CAPABILITY_UNSUPPORTED",
        `Workflow 所需生产能力尚未开放：${unsupported.sort().join(", ")}。`,
        { capabilities: unsupported.sort() },
      );
    }
  }

  private compileCommand(command: StartWorkflowRunCommand): WorkflowIR {
    const versions = new Map<string, NonNullable<StartWorkflowRunCommand["workflowDependencies"]>[number]>();
    const add = (version: NonNullable<StartWorkflowRunCommand["workflowDependencies"]>[number]): void => {
      if (!isWorkflowVersion(version)) {
        throw new RuntimePortError("RUNTIME_CAPABILITY_UNSUPPORTED", "Subworkflow dependency 必须是不可变 WorkflowVersion。");
      }
      const key = `${version.workflowId}:${version.id}`;
      const current = versions.get(key);
      if (current && current.contentHash !== version.contentHash) {
        throw new RuntimePortError("RUNTIME_CAPABILITY_UNSUPPORTED", `Subworkflow dependency ${key} 存在冲突版本。`);
      }
      versions.set(key, version);
    };
    if (isWorkflowVersion(command.workflow)) add(command.workflow);
    for (const version of command.workflowDependencies ?? []) add(version);
    const agentVersions = new Map<string, AgentVersion>();
    for (const version of command.agentDependencies ?? []) {
      const key = `${version.agentProfileId}:${version.id}`;
      const current = agentVersions.get(key);
      if (current && stableSerialize(current) !== stableSerialize(version)) {
        throw new RuntimePortError("RUNTIME_CAPABILITY_UNSUPPORTED", `Agent dependency ${key} 存在冲突版本。`);
      }
      agentVersions.set(key, version);
    }
    const approvalPolicyIds = new Set(command.approvalPolicyIds ?? []);
    return compileWorkflowForRuntime(command.workflow, {
      ...(versions.size === 0 ? {} : {
        workflowVersions: {
          resolvePublishedVersion: (workflowId: string, versionId: string) => versions.get(`${workflowId}:${versionId}`),
        },
      }),
      ...(agentVersions.size === 0 ? {} : {
        agentVersions: {
          resolvePublishedVersion: (agentProfileId: string, agentVersionId: string) => agentVersions.get(`${agentProfileId}:${agentVersionId}`),
        },
      }),
      ...(approvalPolicyIds.size === 0 ? {} : {
        approvalPolicies: { hasPolicy: (policyId: string) => approvalPolicyIds.has(policyId) },
      }),
    });
  }

  private assertCommand(command: StartWorkflowRunCommand, ir: WorkflowIR): void {
    if (command.targetNodeId && !ir.nodes.some((node) => node.id === command.targetNodeId)) {
      throw new RuntimePortError("RUNTIME_NOT_FOUND", `Workflow 节点 ${command.targetNodeId} 不存在。`);
    }
    if (ir.nodes.some((node) => node.type === "tool") && typeof command.requestContext?.ownerId !== "string") {
      throw new RuntimePortError("RUNTIME_OWNERSHIP_CONFLICT", "包含 Tool 节点的 Workflow 必须提供 ownerId。");
    }
    if (command.mode === "node-test") return;
    const start = ir.nodes.find((node) => node.type === "start");
    if (!start) throw new RuntimePortError("RUNTIME_CAPABILITY_UNSUPPORTED", "Workflow 缺少 Start 节点。");
    const config = start.config as StartNodeConfig;
    for (const field of config.inputs) {
      const value = command.inputs?.[field.id] ?? field.defaultValue;
      const label = field.name === field.id ? field.id : `${field.name}（${field.id}）`;
      if (value === undefined) {
        if (field.required) throw new RuntimePortError("RUNTIME_INPUT_INVALID", `缺少必填工作流输入 ${label}。`);
        continue;
      }
      try { assertWorkflowValueType(label, field.dataType, value); }
      catch (error) {
        if (!(error instanceof TypeError)) throw error;
        throw new RuntimePortError("RUNTIME_INPUT_INVALID", error.message);
      }
    }
  }

  private async requireRecord(runId: string): Promise<StoredMastraWorkflowRun> {
    const record = await this.runs.get(runId);
    if (!record || !matchesServiceTenant(record.tenant)) throw new RuntimePortError("RUNTIME_NOT_FOUND", `Workflow run ${runId} 不存在。`);
    return record;
  }

  private async restoreNativeRun(record: StoredMastraWorkflowRun, cancelling = false): Promise<NativeRun> {
    if (record.tenant) assertTenantWorkflowIsolated(record.ir, cancelling || this.tenantModelsEnabled);
    const compiled = this.compiler.compile(record.ir, record);
    return compiled.workflow.createRun({ runId: record.nativeRunId });
  }

  private async nativeResumeStep(
    record: StoredMastraWorkflowRun,
    productStepId: string | undefined,
  ): Promise<string | string[] | undefined> {
    if (!productStepId) return undefined;
    const node = record.ir.nodes.find((candidate) => candidate.id === productStepId);
    if (!node) return productStepId;
    if (node.kind === "subworkflow" || node.kind === "human-approval") {
      const compiled = this.compiler.compile(record.ir, record);
      const state = await compiled.workflow.getWorkflowRunById(record.nativeRunId, { withNestedWorkflows: true });
      const suspendedSteps = state ? getWorkflowSuspendedSteps(state) : [];
      if (node.kind === "human-approval") {
        // 条件分支中的审批经由 Mastra 内部 Workflow 挂起，恢复时需要完整执行路径。
        return suspendedSteps.find((item) => item.path.at(-1) === node.id)?.path ?? productStepId;
      }
      const containerId = `${node.id}-container`;
      return suspendedSteps.find((item) => item.path.includes(containerId))?.path ?? containerId;
    }
    return node.kind === "loop" || node.kind === "iteration" || node.kind === "parallel"
      ? `${node.id}-container`
      : productStepId;
  }

  private interruptDecision(
    command: ResumeWorkflowRunCommand,
  ): { interruptId: string; idempotencyKey: string; decisionHash: string } | undefined {
    const interrupt = command.interrupt;
    if (!interrupt) return undefined;
    if (
      !interrupt.interruptId.trim()
      || !interrupt.idempotencyKey.trim()
      || (interrupt.action !== "approve" && interrupt.action !== "reject")
    ) {
      throw new RuntimePortError("RUNTIME_INPUT_INVALID", "Human Approval interrupt command 不完整。");
    }
    const resumeAction = command.resumeData.action;
    const resumeInterruptId = typeof command.resumeData.interruptId === "string"
      ? command.resumeData.interruptId
      : command.resumeData.approvalRequestId;
    if (resumeAction !== interrupt.action || resumeInterruptId !== interrupt.interruptId) {
      throw new RuntimePortError("RUNTIME_OWNERSHIP_CONFLICT", "Human Approval resume data 与 interrupt command 不一致。");
    }
    return {
      interruptId: interrupt.interruptId,
      idempotencyKey: interrupt.idempotencyKey,
      decisionHash: createHash("sha256").update(stableSerialize({
        interruptId: interrupt.interruptId,
        action: interrupt.action,
        data: command.resumeData.data ?? {},
      })).digest("hex"),
    };
  }

  private matchesReceipt(
    record: StoredMastraWorkflowRun,
    decision: { interruptId: string; idempotencyKey: string; decisionHash: string },
  ): boolean {
    const receipt = record.interruptDecision;
    return Boolean(receipt)
      && receipt!.interruptId === decision.interruptId
      && receipt!.idempotencyKey === decision.idempotencyKey
      && receipt!.decisionHash === decision.decisionHash;
  }

  private async assertInterruptResume(
    record: StoredMastraWorkflowRun,
    command: ResumeWorkflowRunCommand,
    resumeStep: string | string[] | undefined,
    productStepId: string | undefined,
    allowAutomaticTimeout = false,
  ): Promise<Record<string, unknown>> {
    const node = productStepId
      ? record.ir.nodes.find((candidate) => candidate.id === productStepId)
      : undefined;
    if (node?.kind !== "human-approval") {
      if (command.interrupt) {
        throw new RuntimePortError("RUNTIME_OWNERSHIP_CONFLICT", "非 Human Approval 节点不得携带 interrupt 决定。");
      }
      return command.resumeData;
    }
    const automaticTimeout = allowAutomaticTimeout && command.resumeData.action === "timeout";
    const timeoutInterruptId = typeof command.resumeData.interruptId === "string"
      ? command.resumeData.interruptId
      : command.resumeData.approvalRequestId;
    const decision = automaticTimeout && typeof timeoutInterruptId === "string"
      ? { interruptId: timeoutInterruptId, idempotencyKey: "", decisionHash: "" }
      : this.interruptDecision(command);
    if (!decision) throw new RuntimePortError("RUNTIME_OWNERSHIP_CONFLICT", "Human Approval 必须携带 run-scoped interrupt 决定。");
    const mapping = await this.runMappings.get("workflow", command.runId);
    if (!mapping || mapping.mastraRunId !== record.nativeRunId) {
      throw new RuntimePortError(
        "RUNTIME_OWNERSHIP_CONFLICT",
        "Human Approval 无法通过 product/native run mapping 定位同一 Mastra snapshot。",
        { runId: command.runId, interruptId: decision.interruptId },
      );
    }
    const compiled = this.compiler.compile(record.ir, record);
    const state = await compiled.workflow.getWorkflowRunById(record.nativeRunId, { withNestedWorkflows: true });
    const expectedPath = Array.isArray(resumeStep) ? resumeStep : resumeStep ? [resumeStep] : [node.id];
    const suspended = state
      ? getWorkflowSuspendedSteps(state).find((item) => (
        stableSerialize(item.path) === stableSerialize(expectedPath)
        || item.path.at(-1) === node.id
      ))
      : undefined;
    const payload = approvalSuspendPayload(suspended?.suspendPayload) ?? {};
    const payloadInterruptId = typeof payload.interruptId === "string"
      ? payload.interruptId
      : payload.approvalRequestId;
    if (
      payload.kind !== "approval"
      || payloadInterruptId !== decision.interruptId
    ) {
      throw new RuntimePortError(
        "RUNTIME_OWNERSHIP_CONFLICT",
        "Human Approval interrupt identity 与 Mastra suspended snapshot 不一致。",
        { runId: command.runId, nodeId: node.id, interruptId: decision.interruptId },
      );
    }
    if (!automaticTimeout) {
      const data = command.resumeData.data ?? {};
      const diagnostics = validateWorkflowJsonSchema(
        data,
        payload.decisionSchema as Parameters<typeof validateWorkflowJsonSchema>[1],
        node.id,
        ["decision"],
      );
      if (diagnostics.length > 0) {
        throw new RuntimePortError(
          "RUNTIME_INPUT_INVALID",
          "Human Approval decision data 不符合 decisionSchema。",
          { diagnostics },
        );
      }
    }
    if (typeof payload.deadline === "number" && payload.deadline <= Date.now()) {
      return {
        interruptId: decision.interruptId,
        approvalRequestId: decision.interruptId,
        action: "timeout",
        data: {},
        timedOut: true,
      };
    }
    if (automaticTimeout) {
      throw new RuntimePortError("RUNTIME_TERMINAL_CONFLICT", "Human Approval 尚未达到 timeout deadline。");
    }
    return command.resumeData;
  }

  private async expireWaitingRun(
    record: StoredMastraWorkflowRun,
    snapshot: WorkflowRunSnapshot,
  ): Promise<WorkflowRunSnapshot> {
    const setup = await this.withRunControl(snapshot.id, async () => {
      const active = this.active.get(snapshot.id);
      if (this.draining) return { completion: this.projectSnapshot(snapshot) };
      if (active) return { completion: active.completion };
      const latestRecord = await this.requireRecord(snapshot.id);
      const latestSnapshot = await this.enrichWaitingSnapshot(latestRecord, latestRecord.snapshot);
      const waiting = latestSnapshot.waiting?.waiting;
      if (
        latestSnapshot.status !== "waiting"
        || waiting?.kind !== "approval"
        || waiting.deadline > Date.now()
      ) {
        return { completion: Promise.resolve(await this.projectSnapshot(latestSnapshot)) };
      }
      const productStepId = latestSnapshot.waiting?.nodeId;
      const resumeStep = await this.nativeResumeStep(latestRecord, productStepId);
      const timeoutCommand: ResumeWorkflowRunCommand = {
        runId: snapshot.id,
        stepId: productStepId,
        resumeData: {
          interruptId: waiting.interruptId,
          approvalRequestId: waiting.interruptId,
          action: "timeout",
          data: {},
          timedOut: true,
        },
      };
      const resumeData = await this.assertInterruptResume(
        latestRecord,
        timeoutCommand,
        resumeStep,
        productStepId,
        true,
      );
      const native = await this.restoreNativeRun(latestRecord);
      const trace = recordWorkflowTrace({ ...latestSnapshot, status: "running", finishedAt: undefined },
        latestRecord.tenant ? undefined : this.langfuse, "approval");
      const runningRecord: StoredMastraWorkflowRun = { ...latestRecord, snapshot: trace.snapshot };
      await this.runs.update(runningRecord);
      await this.journal.appendWorkflow(snapshot.id, { type: "run.status", status: "running" });
      const completion = this.executeResume(
        runningRecord,
        native,
        { ...timeoutCommand, resumeData },
        resumeStep,
        trace.tracingOptions,
      );
      this.active.set(snapshot.id, { native, completion, cancelRequested: false });
      void completion.catch(() => undefined);
      return { completion };
    });
    return setup.completion;
  }

  private async cleanupExpiredTechnicalState(): Promise<void> {
    for await (const runId of this.runs.cleanupExpired()) {
      await Promise.all([this.runMappings.remove("workflow", runId), this.journal.removeWorkflow(runId)]);
    }
  }

  private async enrichWaitingSnapshot(
    record: StoredMastraWorkflowRun,
    snapshot: WorkflowRunSnapshot,
  ): Promise<WorkflowRunSnapshot> {
    if (snapshot.status !== "waiting" || snapshot.waiting?.waiting || snapshot.waiting?.recovery) return snapshot;
    const compiled = this.compiler.compile(record.ir, record);
    const state = await compiled.workflow.getWorkflowRunById(record.nativeRunId, { withNestedWorkflows: true });
    const suspended = state ? getWorkflowSuspendedSteps(state)[0] : undefined;
    const waiting = waitingMetadataFromPayload(suspended?.suspendPayload);
    if (!waiting) return snapshot;
    const nodeId = snapshot.waiting?.nodeId
      ?? Object.values(snapshot.nodeRuns).find((node) => node.status === "waiting")?.nodeId
      ?? suspended?.path.at(-1);
    if (!nodeId) return snapshot;
    return {
      ...snapshot,
      waiting: {
        nodeId,
        reason: "Human approval pending",
        waiting,
      },
    };
  }

  private async withRunControl<T>(runId: string, action: () => Promise<T>): Promise<T> {
    const previous = this.controlQueues.get(runId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.catch(() => undefined).then(() => gate);
    this.controlQueues.set(runId, queued);
    await previous.catch(() => undefined);
    try {
      return await action();
    } finally {
      release();
      if (this.controlQueues.get(runId) === queued) this.controlQueues.delete(runId);
    }
  }

  private async *observe(runId: string, sinceId: number, signal?: AbortSignal): AsyncIterable<WorkflowRuntimeEvent> {
    await this.requireRecord(runId);
    if (signal?.aborted) return;
    const queue = new AsyncEventQueue<WorkflowRuntimeEvent>();
    const close = () => queue.close();
    signal?.addEventListener("abort", close, { once: true });
    const unsubscribe = this.journal.subscribeWorkflow(runId, (event) => queue.push(event));
    let lastId = sinceId;
    try {
      for (const event of await this.journal.listWorkflow(runId, sinceId)) {
        if (signal?.aborted) return;
        lastId = Math.max(lastId, event.id);
        yield event;
        if (event.type === "run.status" && isTerminalWorkflowRunStatus(event.status)) return;
      }
      for await (const event of queue) {
        if (signal?.aborted) return;
        if (event.id <= lastId) continue;
        lastId = event.id;
        yield event;
        if (event.type === "run.status" && isTerminalWorkflowRunStatus(event.status)) return;
      }
    } finally {
      unsubscribe();
      signal?.removeEventListener("abort", close);
      queue.close();
    }
  }

  private async *observeAfterMaintenance(runId: string, sinceId: number, signal?: AbortSignal): AsyncIterable<WorkflowRuntimeEvent> {
    await this.get(runId);
    yield* this.observe(runId, sinceId, signal);
  }
}
