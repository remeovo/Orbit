import type Database from "better-sqlite3";

/** 评测工件和运行索引与产品数据一起备份。 */
export function migrateEvaluations(db: Database.Database) {
  db.transaction(() => {
    db.exec(`
      create table if not exists evaluation_datasets (hash text primary key, body_json text not null);
      create table if not exists evaluation_experiments (
        id text primary key, name text not null, dataset_hash text not null references evaluation_datasets(hash),
        target_json text not null, arms_json text not null, scorer text not null, created_at integer not null, cancel_requested integer not null default 0
      );
      create table if not exists evaluation_tasks (
        experiment_id text not null references evaluation_experiments(id) on delete cascade,
        case_index integer not null, arm text not null, run_id text not null unique,
        status text not null check(status in ('queued','running','passed','failed','execution_error','scoring_error','cancelled')),
        started_at integer, result_json text, primary key(experiment_id, case_index, arm)
      );
      create index if not exists evaluation_tasks_pending on evaluation_tasks(status, experiment_id, case_index);
    `);
    db.prepare("insert or ignore into schema_migrations values (?,?)").run(31, Date.now());
  }).immediate();
}
