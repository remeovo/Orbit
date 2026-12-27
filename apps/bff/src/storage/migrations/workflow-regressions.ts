import type Database from "better-sqlite3";

/** 回归配置独立于可导入的草稿正文，删除草稿时同步回收。 */
export function migrateWorkflowRegressions(db: Database.Database) {
  db.transaction(() => {
    db.exec(`create table if not exists workflow_regressions (
      issuer text not null, tenant_id text not null, workflow_id text not null,
      suite_id text not null, text text not null, baseline_version_id text, attempt_id text, result_json text,
      primary key (issuer, tenant_id, workflow_id),
      foreign key (issuer, tenant_id, workflow_id) references workflow_drafts(issuer, tenant_id, id) on delete cascade
    );`);
    db.prepare("insert or ignore into schema_migrations(version,applied_at) values (?,?)").run(31, Date.now());
  }).immediate();
}
