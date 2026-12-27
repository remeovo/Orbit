import type Database from "better-sqlite3";

/** 同一用例可以在每个评测组保留多个独立运行，旧任务沿用样本序号 0。 */
export function migrateEvaluationSampling(db: Database.Database) {
  db.transaction(() => {
    db.exec(`
      alter table evaluation_experiments add column samples_per_case integer not null default 1;
      alter table evaluation_tasks rename to evaluation_tasks_v31;
      create table evaluation_tasks (
        experiment_id text not null references evaluation_experiments(id) on delete cascade,
        case_index integer not null, sample_index integer not null default 0, arm text not null, run_id text not null unique,
        status text not null check(status in ('queued','running','passed','failed','execution_error','scoring_error','cancelled')),
        started_at integer, result_json text, primary key(experiment_id, case_index, sample_index, arm)
      );
      insert into evaluation_tasks(rowid,experiment_id,case_index,arm,run_id,status,started_at,result_json)
        select rowid,experiment_id,case_index,arm,run_id,status,started_at,result_json from evaluation_tasks_v31;
      drop table evaluation_tasks_v31;
      create index evaluation_tasks_pending on evaluation_tasks(status, experiment_id, case_index);
    `);
    db.prepare("insert or ignore into schema_migrations values (?,?)").run(32, Date.now());
  }).immediate();
}
