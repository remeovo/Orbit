import type Database from "better-sqlite3";

/** 产品运行与队列任务同库，终态后只保留路由标识与最后的尝试号。 */
export function migrateWorkflowWorkerJobs(db: Database.Database) {
  db.transaction(() => {
    db.exec(`create table if not exists workflow_worker_jobs (
      run_id text primary key, issuer text not null default '' check (issuer=''),
      tenant_id text not null default '' check (tenant_id=''),
      command_json text, attempt_id text, attempts integer not null default 0,
      lease_until integer not null default 0, created_at integer not null,
      foreign key (issuer, tenant_id, run_id) references workflow_runs(issuer,tenant_id,id) on delete cascade
    );
    create index if not exists workflow_worker_pending on workflow_worker_jobs(created_at,run_id) where command_json is not null;`);
    db.prepare("insert or ignore into schema_migrations values (?,?)").run(32, Date.now());
  }).immediate();
}

/** 旧任务保留原执行语义，新任务可保存版本化检查点序列。 */
export function migrateWorkflowWorkerCheckpoints(db: Database.Database) {
  db.transaction(() => {
    db.exec("alter table workflow_worker_jobs add column checkpoints_json text");
    db.prepare("insert or ignore into schema_migrations values (?,?)").run(33, Date.now());
  }).immediate();
}

/** 固定归档工具与首次派发意图随产品运行持久化。 */
export function migrateWorkflowWorkerArchive(db: Database.Database) {
  db.transaction(() => {
    db.exec("alter table workflow_worker_jobs add column archive_tool_id text; alter table workflow_worker_jobs add column archive_json text");
    db.prepare("insert or ignore into schema_migrations values (?,?)").run(34, Date.now());
  }).immediate();
}

/** 保存当前已受理的核对令牌，使重试请求在 BFF 重启后仍幂等。 */
export function migrateWorkflowWorkerArchiveRecovery(db: Database.Database) {
  db.transaction(() => {
    db.exec("alter table workflow_worker_jobs add column archive_recovery_id text");
    db.prepare("insert or ignore into schema_migrations values (?,?)").run(35, Date.now());
  }).immediate();
}
