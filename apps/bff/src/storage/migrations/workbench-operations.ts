import type Database from "better-sqlite3";
/** 产品副作用日志独立于消息；未知结果保留待核对，不自动重发。 */
export function migrateWorkbenchOperations(db: Database.Database) {
  db.transaction(() => {
    db.exec(`create table workbench_operations (
      session_id text not null, id text not null, turn_id text not null, content_json text not null,
      primary key(session_id,id), foreign key(session_id,turn_id) references workbench_turns(session_id,id)
    )`);
    db.prepare("insert into schema_migrations(version,applied_at) values (?,?)").run(19, Date.now());
  })();
}
