import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { EVALUATION_SCORER, EVALUATION_TOOL_SCORER, EVALUATION_DIALOGUE_SCORER, parseEvaluationInput, scoreEvaluationCase, type EvaluationCase, type EvaluationResult, type EvaluationTurn, type EvaluationReport, type EvaluationTarget } from "@orbit/runtime-contracts";
import { createContentHash, isTerminalWorkflowRunStatus, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { WorkflowRunControlError } from "../workflow-runs/workflow-runs.errors.js";
import { WorkflowRunsService } from "../workflow-runs/workflow-runs.service.js";
import { EvaluationRegressionSets } from "./evaluation-regression-sets.service.js";
import { EvaluationRepository, type EvaluationTaskRow } from "./evaluation-repository.js";
import { evaluationDialogue, evaluationOutput, evaluationToolCalls } from "./evaluation-output.js";
import { EvaluationTargets } from "./evaluation-targets.js";

const runTimeoutMs = 120_000;

/** Runs one evaluation case at a time and reconciles the same run ID after restart. */
@Injectable()
export class EvaluationsService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setTimeout>;
  private active?: Promise<void>;
  private stopping = false;
  private lastFailure = "";
  private readonly runInWorkerScope = AsyncLocalStorage.snapshot();

  constructor(
    @Inject(EvaluationRepository) private readonly repository: EvaluationRepository,
    @Inject(EvaluationRegressionSets) private readonly regressionSets: EvaluationRegressionSets,
    @Inject(EvaluationTargets) private readonly targets: EvaluationTargets,
    @Inject(WorkflowRunsService) private readonly runs: Pick<WorkflowRunsService, "get" | "cancel">,
  ) {}

  onModuleInit() {
    this.wake();
  }

  async onModuleDestroy() {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.active;
  }

  /** 复测从保存的来源读取数据集和基线，再走正常发布版本校验。 */
  retest(id: string, body: unknown) {
    const source = this.repository.get(id);
    if (source.completed !== source.total) throw new WorkflowRunControlError(409, "EVALUATION_BUSY", "请等来源评测结束后再复测。");
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new WorkflowRunControlError(400, "EVALUATION_INPUT_INVALID", "复测配置需要 JSON 对象。");
    const options = body as Record<string, unknown>;
    if (Object.hasOwn(options, "gatePolicy")) throw new WorkflowRunControlError(400, "EVALUATION_INPUT_INVALID", "复测沿用来源门禁规则，调整门禁请新建评测。");
    const { name, candidate = source.target.candidate, samplesPerCase = source.samplesPerCase } = options;
    return this.create({ name, target: { ...source.target, candidate }, samplesPerCase, dataset: source.dataset, ...(source.gatePolicy ? { gatePolicy: source.gatePolicy } : {}) }, source);
  }

  async create(body: unknown, source?: EvaluationReport) {
    let regressionVersionId = source?.regressionVersion?.id;
    if (!source && body && typeof body === "object" && Object.hasOwn(body, "regressionVersionId")) {
      const { regressionVersionId: versionId, dataset, name, target, samplesPerCase, gatePolicy } = body as Record<string, unknown>;
      if (typeof versionId !== "string" || !versionId || dataset !== undefined) {
        throw new WorkflowRunControlError(400, "EVALUATION_INPUT_INVALID", "请选择一个回归集发布版本或上传数据集。");
      }
      const version = this.regressionSets.version(versionId);
      regressionVersionId = version.id;
      body = { name, target, samplesPerCase, ...(gatePolicy === undefined ? {} : { gatePolicy }), dataset: { name: version.name, cases: version.entries.map(entry => entry.item) } };
    }
    let input;
    try { input = parseEvaluationInput(body); }
    catch (error) { throw new WorkflowRunControlError(400, "EVALUATION_INPUT_INVALID", error instanceof Error ? error.message : "评测配置无效。"); }
    const arms = await this.targets.resolve(input.target, input.dataset.cases);
    const hash = await createContentHash(input.dataset);
    if (source && (source.datasetHash !== hash || source.arms.some(original => original.key !== "candidate"
      && !arms.some(arm => arm.key === original.key && arm.versionId === original.versionId && arm.contentHash === original.contentHash)))) {
      throw new WorkflowRunControlError(409, "EVALUATION_SOURCE_CHANGED", "来源数据集或基线与保存记录不一致，无法复测。");
    }
    const id = randomUUID();
    this.repository.create(id, input, hash, arms, source?.id, regressionVersionId);
    const report = this.repository.get(id);
    this.wake();
    return report;
  }

  cancel(id: string) { this.repository.requestCancel(id); this.wake(); return this.repository.get(id); }

  list() { return this.repository.list(); }
  history(before?: string) { return this.repository.history(before); }
  get(id: string) { return this.repository.get(id); }

  private wake() {
    if (this.stopping || this.active) return;
    clearTimeout(this.timer);
    let busy = true;
    // A batch can outlive its HTTP submission, so it starts outside the request trace.
    this.active = this.runInWorkerScope(async () => {
      const task = this.repository.next();
      busy = Boolean(task);
      if (task) await this.tick(task);
      this.lastFailure = "";
    }).catch(error => {
      const message = String(error);
      if (this.lastFailure !== message) console.error("Evaluation worker failed", message);
      this.lastFailure = message;
    }).finally(() => {
      this.active = undefined;
      if (this.stopping || (!busy && !this.lastFailure)) return;
      this.timer = setTimeout(() => this.wake(), 750);
      this.timer.unref();
    });
  }

  private async tick(task: EvaluationTaskRow) {
    const id = task.run_id;
    if (task.status === "queued") {
      if (!this.repository.claim(id, Date.now())) return;
      const { target, arms, item, scorer } = this.repository.specification(task.experiment_id, task.case_index);
      let run: WorkflowRunSnapshot;
      try { run = await this.targets.start(target, arms.find(arm => arm.key === task.arm)!, item, id); }
      catch (error) {
        if (error instanceof WorkflowRunControlError && error.code === "WORKFLOW_START_UNCONFIRMED") return;
        this.repository.finish(id, "execution_error", { error: error instanceof WorkflowRunControlError ? error.code : "EVALUATION_START_FAILED" });
        return;
      }
      this.record(run, target.kind, item, scorer);
      return;
    }
    const expired = Date.now() - task.started_at! >= runTimeoutMs;
    let run: WorkflowRunSnapshot;
    try { run = await this.runs.get(id, AbortSignal.timeout(3_000)); }
    catch {
      if (expired) this.repository.finish(id, "execution_error", { error: "EVALUATION_RUN_UNCONFIRMED" });
      return;
    }
    if (isTerminalWorkflowRunStatus(run.status)) { this.recordPersisted(task, run); return; }
    if (expired || task.cancel_requested || run.status === "waiting") {
      // Never submit the same logical case again after an ambiguous start.
      if (run.error?.code === "WORKFLOW_START_UNCONFIRMED") {
        if (!expired) return;
        this.repository.finish(id, "execution_error", { error: run.error.code });
        return;
      }
      try {
        const cancelled = await this.runs.cancel(id);
        if (cancelled.status === "succeeded" || cancelled.status === "failed") { this.recordPersisted(task, cancelled); return; }
        if (task.cancel_requested && cancelled.status === "cancelled") this.repository.finish(id, "cancelled", { runStatus: cancelled.status });
        else this.repository.finish(id, "execution_error", { error: cancelled.status === "cancelled" ? "EVALUATION_RUN_TIMEOUT_OR_WAITING" : "EVALUATION_CANCEL_UNCONFIRMED", runStatus: cancelled.status });
      } catch {
        this.repository.finish(id, "execution_error", { error: "EVALUATION_CANCEL_UNCONFIRMED" });
      }
    }
  }

  private recordPersisted(task: EvaluationTaskRow, run: WorkflowRunSnapshot) {
    const { item, scorer, target } = this.repository.specification(task.experiment_id, task.case_index);
    this.record(run, target.kind, item, scorer);
  }

  private record(run: WorkflowRunSnapshot, kind: EvaluationTarget["kind"], item: EvaluationCase, scorer: string) {
    if (!isTerminalWorkflowRunStatus(run.status)) return;
    const durationMs = run.startedAt !== undefined && run.finishedAt !== undefined ? Math.max(0, run.finishedAt - run.startedAt) : undefined;
    const execution = { runStatus: run.status, durationMs };
    if (item.followUps) {
      if (scorer !== EVALUATION_DIALOGUE_SCORER) this.repository.finish(run.id, "scoring_error", { ...execution, error: "EVALUATION_SCORING_FAILED" });
      else this.recordDialogue(run, [item, ...item.followUps], execution);
      return;
    }
    if (run.status !== "succeeded") {
      // Schema violations are attributable to the candidate output, unlike provider errors.
      const code = run.error?.code ?? (run.status === "cancelled" ? "EVALUATION_RUN_CANCELLED" : "EVALUATION_RUN_FAILED");
      const invalidOutput = code === "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID"
        || Object.values(run.nodeRuns).some(node => node.error?.code === "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID");
      this.repository.finish(run.id, invalidOutput ? "failed" : run.status === "cancelled" ? "cancelled" : "execution_error", { error: code, ...execution });
      return;
    }
    try {
      if (scorer !== EVALUATION_SCORER && scorer !== EVALUATION_TOOL_SCORER && scorer !== EVALUATION_DIALOGUE_SCORER) throw new Error("Unknown scorer version");
      const toolCalls = item.toolFixtures === undefined ? undefined : evaluationToolCalls(run);
      if (item.toolFixtures !== undefined && toolCalls === undefined) {
        this.repository.finish(run.id, "scoring_error", { error: "EVALUATION_TOOL_TRACE_UNAVAILABLE", ...execution });
        return;
      }
      const output = evaluationOutput(kind, run);
      const checks = scoreEvaluationCase(item, output, toolCalls);
      this.repository.finish(run.id, checks.every(check => check.passed) ? "passed" : "failed", { checks, toolCalls, ...execution });
    } catch {
      this.repository.finish(run.id, "scoring_error", { error: "EVALUATION_SCORING_FAILED", ...execution });
    }
  }

  private recordDialogue(run: WorkflowRunSnapshot, defined: EvaluationTurn[], execution: Pick<EvaluationResult, "runStatus" | "durationMs">) {
    const observed = evaluationDialogue(run);
    try {
      const turns = observed.turns?.map((turn, index) => ({ ...turn, checks: turn.toolCalls === null ? undefined
        : scoreEvaluationCase(defined[index]!, turn.output, turn.toolCalls) }));
      const result = { ...execution, turns, failedTurn: observed.failedTurn };
      if (run.status !== "succeeded") {
        const agentError = Object.values(run.nodeRuns).find(node => node.error?.code === "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID")?.error;
        const error = agentError?.code ?? run.error?.code ?? "EVALUATION_RUN_FAILED";
        const status = run.status === "cancelled" ? "cancelled" : error === "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID" ? "failed" : "execution_error";
        this.repository.finish(run.id, status, { ...result, error });
        return;
      }
      if (!turns || turns.length !== defined.length || turns.some(turn => !turn.checks)) {
        this.repository.finish(run.id, "scoring_error", { ...result, error: "EVALUATION_DIALOGUE_TRACE_UNAVAILABLE" });
        return;
      }
      this.repository.finish(run.id, turns.every(turn => turn.checks?.every(check => check.passed)) ? "passed" : "failed", result);
    } catch {
      this.repository.finish(run.id, "scoring_error", { ...execution, error: "EVALUATION_SCORING_FAILED" });
    }
  }
}
