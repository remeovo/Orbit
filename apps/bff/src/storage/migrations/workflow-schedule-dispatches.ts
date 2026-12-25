import type Database from "better-sqlite3";

/** Keep the dispatch receipt independent of the lifecycle of the schedule and run. */
export function migrateWorkflowScheduleDispatches(db: Database.Database) {
  db.transaction(() => {
    db.exec(`
      create table workflow_schedule_dispatches (
        run_id text primary key, schedule_id text not null, scheduled_at integer not null,
        status text not null check(status in ('pending','started','missed','overlap','failed')), message text
      );
      create index workflow_schedule_dispatches_history on workflow_schedule_dispatches(schedule_id, scheduled_at desc);
    `);
    db.prepare("insert into schema_migrations values (?,?)").run(29, Date.now());
  }).immediate();
}
