import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  compareRegressionRuns, evaluateRegressionRun, isTerminalWorkflowRunStatus, parseRegressionCases,
  WorkflowRegressionInputError, type RegressionRun, type RegressionSide, type StartWorkflowRunInput,
  type WorkflowRegressionEvent, type WorkflowRegressionResult, type WorkflowRunSnapshot,
} from "@orbit/workflow-core";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { WorkflowRegressionRepository } from "../workflows/workflow-regression.repository.js";
import { WorkflowDomainError, WorkflowRevisionConflictError, WorkflowValidationError } from "../workflows/workflows.errors.js";
import { WorkflowsService } from "../workflows/workflows.service.js";
import { WorkflowRunControlError } from "./workflow-runs.errors.js";
import { WorkflowRunsService } from "./workflow-runs.service.js";

type Emit = (event: WorkflowRegressionEvent) => Promise<boolean>;
const stopped = new Error("Workflow regression stopped");

/** 使用服务端保存的用例和草稿，经正常 Runtime 入口执行并记录发布判定。 */
@Injectable()
export class WorkflowRegressionService {
  private readonly active = new Map<string, { attemptId: string; controller: AbortController }>();

  constructor(
    @Inject(WorkflowsService) private readonly workflows: WorkflowsService,
    @Inject(WorkflowRegressionRepository) private readonly repository: WorkflowRegressionRepository,
    @Inject(WorkflowRunsService) private readonly runs: Pick<WorkflowRunsService, "start" | "get" | "cancel">,
    @Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase,
  ) {}

  get(id: string) {
    this.workflows.getDraft(id);
    return this.repository.get(id);
  }

  save(id: string, input: { text?: unknown; baselineVersionId?: unknown; expectedRevision?: unknown }) {
    const { text, baselineVersionId } = input ?? {};
    if (typeof text !== "string" || (baselineVersionId !== undefined && typeof baselineVersionId !== "string")) {
      throw new WorkflowValidationError("请输入回归用例 JSON 并选择有效的基准版本。");
    }
    try {
      if (!parseRegressionCases(text).length) throw new WorkflowRegressionInputError("请至少填写一条回归用例。");
    } catch (error) {
      if (error instanceof WorkflowRegressionInputError) throw new WorkflowValidationError(error.message);
      throw error;
    }
    return this.storage.database.transaction(() => {
      const draft = this.workflows.getDraft(id);
      if (draft.revision !== input.expectedRevision) throw new WorkflowRevisionConflictError(draft);
      if (baselineVersionId !== undefined) this.workflows.getVersion(id, baselineVersionId);
      this.repository.save(id, text, baselineVersionId);
      return this.repository.get(id);
    }).immediate();
  }

  /** 停止指定批次，防止迟到的停止请求影响下一批回归。 */
  stop(id: string, attemptId: unknown) {
    const active = this.active.get(id);
    if (active && active.attemptId === attemptId) active.controller.abort(stopped);
  }

  async run(id: string, input: { expectedRevision?: unknown; suiteId?: unknown }, connection: AbortSignal, emit: Emit) {
    if (this.active.has(id)) throw new WorkflowDomainError("WORKFLOW_REGRESSION_BUSY", "当前工作流正在运行回归。", 409);
    const attemptId = randomUUID();
    const { draft, suiteId, cases, baselineVersionId } = this.storage.database.transaction(() => {
      const draft = this.workflows.getDraft(id);
      if (draft.revision !== input?.expectedRevision) throw new WorkflowRevisionConflictError(draft);
      const config = this.repository.get(id);
      if (!config) throw new WorkflowValidationError("请先保存回归用例。");
      if (config.suiteId !== input.suiteId) {
        throw new WorkflowDomainError("WORKFLOW_REGRESSION_STALE", "保存的回归用例已变更，请重新打开发布面板后再试。", 409);
      }
      const cases = parseRegressionCases(config.text);
      const baselineVersionId = config.baselineVersionId ?? this.workflows.listVersions(id)[0]?.id;
      this.repository.begin(id, attemptId);
      return { draft, suiteId: config.suiteId, cases, baselineVersionId };
    }).immediate();
    const controller = new AbortController();
    const signal = AbortSignal.any([connection, controller.signal]);
    this.active.set(id, { attemptId, controller });
    try {
      if (!await emit({ type: "started", attemptId })) return;
      const failures: WorkflowRegressionResult["failures"] = [];
      for (const test of cases) {
        signal.throwIfAborted();
        const execute = (side: RegressionSide, input: StartWorkflowRunInput) => this.executeCase(input, signal,
          run => emit({ type: "run", name: test.name, side, run }));
        const baseline = baselineVersionId ? await execute("baseline", { workflowId: id, mode: "production", versionId: baselineVersionId, inputs: test.inputs }) : undefined;
        signal.throwIfAborted();
        const candidate = await execute("draft", { workflowId: id, mode: "draft", expectedRevision: draft.revision, inputs: test.inputs });
        const baselinePassed = baseline && evaluateRegressionRun(test, baseline) === "passed";
        if (baseline && !baselinePassed) failures.push({ name: test.name, reason: "baseline" });
        if (evaluateRegressionRun(test, candidate) !== "passed") failures.push({ name: test.name, reason: "draft" });
        else if (baselinePassed && compareRegressionRuns(baseline, candidate, test) !== "same") {
          failures.push({ name: test.name, reason: "comparison" });
        }
      }
      const result: WorkflowRegressionResult = {
        suiteId, revision: draft.revision, baselineVersionId, caseCount: cases.length,
        status: failures.length ? "failed" : "passed", failures, checkedAt: Date.now(),
      };
      signal.throwIfAborted();
      if (!this.repository.finish(id, attemptId, result)) {
        throw new WorkflowDomainError("WORKFLOW_REGRESSION_STALE", "回归期间草稿或用例已变更，请重新运行回归。", 409);
      }
      await emit({ type: "result", result });
    } catch (error) {
      if (error !== stopped) throw error;
      await emit({ type: "stopped" });
    } finally { this.active.delete(id); }
  }

  private async executeCase(input: StartWorkflowRunInput, signal: AbortSignal, report: (run: RegressionRun) => Promise<boolean>): Promise<RegressionRun> {
    let snapshot: WorkflowRunSnapshot | undefined;
    try {
      snapshot = await this.runs.start(input);
      const project = ({ id, status, output, error, waiting }: WorkflowRunSnapshot): RegressionRun => ({ id, status, output, error, waiting });
      await report(project(snapshot));
      while (!isTerminalWorkflowRunStatus(snapshot.status) && snapshot.status !== "waiting") {
        await delay(600, undefined, { signal });
        const previousStatus = snapshot.status;
        snapshot = await this.runs.get(snapshot.id, signal);
        if (snapshot.status !== previousStatus) await report(project(snapshot));
      }
      signal.throwIfAborted();
      return project(snapshot);
    } catch (error) {
      if (!snapshot && !signal.aborted && error instanceof WorkflowRunControlError && [400, 422].includes(error.statusCode)) {
        const rejected = { status: "rejected", error: { code: error.code, message: error.message } } as const;
        await report(rejected);
        return rejected;
      }
      if (snapshot && !isTerminalWorkflowRunStatus(snapshot.status)) {
        try { await this.runs.cancel(snapshot.id); }
        catch (cancelError) {
          if (!(cancelError instanceof WorkflowRunControlError) || cancelError.code !== "WORKFLOW_RUN_TERMINAL") throw cancelError;
        }
      }
      signal.throwIfAborted();
      throw error;
    }
  }
}
