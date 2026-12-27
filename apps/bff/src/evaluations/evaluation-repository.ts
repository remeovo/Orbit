import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { EVALUATION_SCORER, EVALUATION_TOOL_SCORER, EVALUATION_DIALOGUE_SCORER, type EvaluationScorer, type EvaluationArm, type EvaluationCase, type EvaluationDataset, type EvaluationGatePolicy, type EvaluationHistoryPage, type EvaluationInput, type EvaluationReport, type EvaluationResult, type EvaluationStatus, type EvaluationSummary, type EvaluationTarget, type RegressionSetVersionRef } from "@orbit/runtime-contracts";
import { stableSerialize } from "@orbit/workflow-core";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { WorkflowRunControlError } from "../workflow-runs/workflow-runs.errors.js";

type ExperimentRow = { id: string; name: string; target_json: string; arms_json: string; dataset_hash: string; dataset_name: string; created_at: number; samples_per_case: number; source_evaluation_id: string | null; regression_version_id: string | null; gate_policy_json: string | null; scorer: EvaluationScorer; total: number; completed: number };
/** Persisted task identity used by the local runner. */
export type EvaluationTaskRow = { experiment_id: string; case_index: number; sample_index: number; arm: EvaluationArm["key"]; run_id: string; status: EvaluationStatus; started_at: number | null; cancel_requested: number; result_json: string | null };
const summarize = (row: ExperimentRow): EvaluationSummary => ({ id: row.id, name: row.name, target: JSON.parse(row.target_json) as EvaluationTarget,
  datasetName: row.dataset_name, createdAt: row.created_at, completed: row.completed, total: row.total, samplesPerCase: row.samples_per_case });

const experimentQuery = `select e.*, json_extract(d.body_json, '$.name') as dataset_name,
  count(t.run_id) as total, sum(t.status not in ('queued','running')) as completed
  from evaluation_experiments e join evaluation_datasets d on d.hash=e.dataset_hash
  join evaluation_tasks t on t.experiment_id=e.id`;

/** SQLite owns the job identity before any Runtime request is sent. */
@Injectable()
export class EvaluationRepository {
  constructor(@Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase) {}

  create(id: string, input: EvaluationInput, datasetHash: string, arms: EvaluationArm[], sourceId?: string, regressionVersionId?: string) {
    const db = this.storage.database;
    const datasetJson = stableSerialize(input.dataset);
    const samplesPerCase = input.samplesPerCase ?? 1;
    const scorer = input.dataset.cases.some(item => item.followUps) ? EVALUATION_DIALOGUE_SCORER
      : input.dataset.cases.some(item => item.toolFixtures !== undefined) ? EVALUATION_TOOL_SCORER : EVALUATION_SCORER;
    db.transaction(() => {
      if (db.prepare("select 1 from evaluation_tasks where status in ('queued','running') limit 1").get()) {
        throw new WorkflowRunControlError(409, "EVALUATION_BUSY", "已有评测在运行，请等待完成。");
      }
      db.prepare("insert or ignore into evaluation_datasets values (?,?)").run(datasetHash, datasetJson);
      db.prepare("insert into evaluation_experiments(id,name,dataset_hash,target_json,arms_json,scorer,created_at,samples_per_case,source_evaluation_id,regression_version_id,gate_policy_json) values (?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, input.name, datasetHash, JSON.stringify(input.target), JSON.stringify(arms), scorer, Date.now(), samplesPerCase, sourceId ?? null, regressionVersionId ?? null, input.gatePolicy ? JSON.stringify(input.gatePolicy) : null);
      const insert = db.prepare("insert into evaluation_tasks(experiment_id, case_index, sample_index, arm, run_id, status) values (?,?,?,?,?,'queued')");
      input.dataset.cases.forEach((_, index) => {
        for (let sample = 0; sample < samplesPerCase; sample++) {
          for (const arm of arms) insert.run(id, index, sample, arm.key, randomUUID());
        }
      });
    }).immediate();
  }

  list() {
    const rows = this.storage.database.prepare(`${experimentQuery} group by e.id order by e.created_at desc, e.id desc limit 40`).all() as ExperimentRow[];
    return rows.map(summarize);
  }

  /** 按记录 ID 定位上一页末尾。同一时间创建的记录按 ID 稳定排序。 */
  history(before?: string): EvaluationHistoryPage {
    const size = 20;
    const cursor = before ? "where (e.created_at, e.id) < (select created_at, id from evaluation_experiments where id = @before)" : "";
    const rows = this.storage.database.prepare(`${experimentQuery} ${cursor} group by e.id
      order by e.created_at desc, e.id desc limit @limit`).all({ ...(before ? { before } : {}), limit: size + 1 }) as ExperimentRow[];
    const items = rows.slice(0, size).map(summarize);
    return { items, ...(rows.length > size ? { nextCursor: items.at(-1)?.id } : {}) };
  }

  get(id: string): EvaluationReport {
    const db = this.storage.database;
    const row = db.prepare(`${experimentQuery} where e.id=? group by e.id`).get(id) as ExperimentRow | undefined;
    if (!row) throw new WorkflowRunControlError(404, "EVALUATION_NOT_FOUND", "评测记录不存在。");
    const dataset = db.prepare("select body_json from evaluation_datasets where hash=?").pluck().get(row.dataset_hash) as string;
    const tasks = db.prepare("select * from evaluation_tasks where experiment_id=? order by case_index, sample_index, rowid").all(id) as EvaluationTaskRow[];
    const regressionVersion = row.regression_version_id ? db.prepare(`select v.id, v.set_id as setId, s.name, v.version
      from evaluation_regression_versions v join evaluation_regression_sets s on s.id=v.set_id where v.id=?`).get(row.regression_version_id) as RegressionSetVersionRef : undefined;
    const gatePolicy = row.gate_policy_json ? JSON.parse(row.gate_policy_json) as EvaluationGatePolicy : undefined;
    return { ...summarize(row), ...(gatePolicy ? { gatePolicy } : {}), ...(regressionVersion ? { regressionVersion } : {}), ...(row.source_evaluation_id ? { sourceEvaluationId: row.source_evaluation_id } : {}), dataset: JSON.parse(dataset) as EvaluationDataset, datasetHash: row.dataset_hash, scorer: row.scorer,
      arms: JSON.parse(row.arms_json) as EvaluationArm[], results: tasks.map(task => ({ caseIndex: task.case_index, sampleIndex: task.sample_index,
        arm: task.arm, runId: task.run_id, status: task.status, ...(task.result_json ? JSON.parse(task.result_json) as Pick<EvaluationResult, "runStatus" | "durationMs" | "checks" | "toolCalls" | "turns" | "failedTurn" | "error"> : {}) })) };
  }

  specification(id: string, index: number) {
    const row = this.storage.database.prepare(`select e.target_json,e.arms_json,e.scorer,json_extract(d.body_json, ?) as case_json
      from evaluation_experiments e join evaluation_datasets d on d.hash=e.dataset_hash where e.id=?`)
      .get(`$.cases[${index}]`, id) as Pick<ExperimentRow, "target_json" | "arms_json" | "scorer"> & { case_json: string };
    return { target: JSON.parse(row.target_json) as EvaluationTarget, arms: JSON.parse(row.arms_json) as EvaluationArm[],
      scorer: row.scorer, item: JSON.parse(row.case_json) as EvaluationCase };
  }

  next() {
    return this.storage.database.prepare(`select t.*, e.cancel_requested from evaluation_tasks t join evaluation_experiments e on e.id=t.experiment_id
      where t.status in ('running','queued') order by t.status desc, t.case_index, t.sample_index, t.rowid limit 1`).get() as EvaluationTaskRow | undefined;
  }

  /** 将尚未启动的任务原子移出队列，运行中任务保留至 Runtime 确认。 */
  requestCancel(id: string) {
    const db = this.storage.database;
    db.transaction(() => {
      if (!db.prepare("update evaluation_experiments set cancel_requested=1 where id=?").run(id).changes) {
        throw new WorkflowRunControlError(404, "EVALUATION_NOT_FOUND", "评测记录不存在。");
      }
      db.prepare("update evaluation_tasks set status='cancelled' where experiment_id=? and status='queued'").run(id);
    }).immediate();
  }

  claim(runId: string, now: number) {
    return this.storage.database.prepare(`update evaluation_tasks set status='running', started_at=? where run_id=? and status='queued'
      and not exists (select 1 from evaluation_tasks where status='running')`).run(now, runId).changes === 1;
  }

  finish(runId: string, status: Exclude<EvaluationStatus, "queued" | "running">, result: Pick<EvaluationResult, "runStatus" | "checks" | "durationMs" | "toolCalls" | "turns" | "failedTurn" | "error">) {
    this.storage.database.prepare("update evaluation_tasks set status=?, result_json=? where run_id=? and status='running'")
      .run(status, JSON.stringify(result), runId);
  }
}
