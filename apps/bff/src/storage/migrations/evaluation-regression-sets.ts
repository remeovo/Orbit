import type Database from "better-sqlite3";

/** Published revisions are immutable and can be referenced by saved evaluations. */
export function migrateEvaluationRegressionSets(db: Database.Database) {
  db.transaction(() => {
    db.exec(`
      create table evaluation_regression_sets (
        id text primary key, name text not null unique, revision integer not null default 0, entries_json text not null
      );
      create table evaluation_regression_versions (
        id text primary key, set_id text not null references evaluation_regression_sets(id),
        version integer not null, revision integer not null, entries_json text not null, published_at integer not null,
        unique(set_id, version), unique(set_id, revision)
      );
      alter table evaluation_experiments add column regression_version_id text references evaluation_regression_versions(id);
    `);
    db.prepare("insert or ignore into schema_migrations values (?,?)").run(34, Date.now());
  }).immediate();
}
