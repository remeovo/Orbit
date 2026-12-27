import type Database from "better-sqlite3";
import { migrateEvaluationRegressionSets } from "./evaluation-regression-sets.js";
import { migrateEvaluationSampling } from "./evaluation-sampling.js";
import { migrateEvaluations } from "./evaluations.js";
import { migrateWorkbenchFiles } from "./workbench-files.js";
import { migrateWorkflowRegressions } from "./workflow-regressions.js";
import { migrateWorkflowWorkerArchive, migrateWorkflowWorkerArchiveRecovery, migrateWorkflowWorkerCheckpoints, migrateWorkflowWorkerJobs } from "./workflow-worker-jobs.js";

export const workflowAndEvaluationsVersion = 36;

/** v31–35 来自两条分支，按实际表和列补齐缺失迁移，整库一次提交。 */
export function migrateWorkflowAndEvaluations(db: Database.Database) {
  db.transaction(() => {
    const tables = db.prepare("select name from sqlite_schema where type='table' and name=?");
    const columns = db.prepare("select name from pragma_table_info(?) where name=?");
    const mark = db.prepare("insert or ignore into schema_migrations values (?,?)");
    migrateWorkbenchFiles(db);
    if (!tables.get("evaluation_experiments")) migrateEvaluations(db);
    if (!columns.get("evaluation_tasks", "sample_index")) migrateEvaluationSampling(db);
    if (!columns.get("evaluation_experiments", "source_evaluation_id")) {
      db.exec("alter table evaluation_experiments add column source_evaluation_id text references evaluation_experiments(id)");
      mark.run(33, Date.now());
    }
    if (!columns.get("evaluation_experiments", "regression_version_id")) migrateEvaluationRegressionSets(db);
    if (!columns.get("evaluation_experiments", "gate_policy_json")) {
      db.exec("alter table evaluation_experiments add column gate_policy_json text");
      mark.run(35, Date.now());
    }
    migrateWorkflowRegressions(db);
    migrateWorkflowWorkerJobs(db);
    if (!columns.get("workflow_worker_jobs", "checkpoints_json")) migrateWorkflowWorkerCheckpoints(db);
    if (!columns.get("workflow_worker_jobs", "archive_json")) migrateWorkflowWorkerArchive(db);
    if (!columns.get("workflow_worker_jobs", "archive_recovery_id")) migrateWorkflowWorkerArchiveRecovery(db);
    mark.run(workflowAndEvaluationsVersion, Date.now());
  }).immediate();
}
