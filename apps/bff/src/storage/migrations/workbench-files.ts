import type Database from "better-sqlite3";

/** 消息只保存附件引用，磁盘原件由附件服务按 ID 读取。 */
export function migrateWorkbenchFiles(db: Database.Database) {
  db.transaction(() => {
    db.exec(`create table if not exists workbench_files (
      session_id text not null, id text not null, turn_id text, created_at integer not null,
      digest text not null, name text not null, content_json text not null,
      primary key(session_id,id), foreign key(session_id) references workbench_sessions(id),
      foreign key(session_id,turn_id) references workbench_turns(session_id,id)
    );
    create index if not exists workbench_files_staged on workbench_files(created_at) where turn_id is null;`);
    db.prepare("insert or ignore into schema_migrations(version,applied_at) values (?,?)").run(30, Date.now());
  }).immediate();
}
