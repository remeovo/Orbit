import type Database from "better-sqlite3";

/** 主会话独立存储；不迁移或改写普通聊天、Builder 会话及运行数据。 */
export function migrateWorkbench(database: Database.Database) {
  database.transaction(() => {
    database.exec(`
      create table workbench_sessions (
        id text primary key, revision integer not null check(revision>=0), lifecycle text not null,
        content_json text not null, created_at integer not null, updated_at integer not null,
        check(lifecycle in ('active','archived','deleted'))
      );
      create index workbench_sessions_page on workbench_sessions(lifecycle,updated_at desc,id desc);
      create table workbench_turns (
        session_id text not null references workbench_sessions(id), id text not null,
        ordinal integer not null, content_json text not null, primary key(session_id,id), unique(session_id,ordinal)
      );
      create table workbench_tasks (
        session_id text not null, id text not null, turn_id text not null, content_json text not null,
        primary key(session_id,id), foreign key(session_id,turn_id) references workbench_turns(session_id,id)
      );
      create table workbench_events (
        session_id text not null references workbench_sessions(id), sequence integer not null,
        content_json text not null, primary key(session_id,sequence)
      );
    `);
    database.prepare("insert into schema_migrations(version,applied_at) values (?,?)").run(18, Date.now());
  })();
}
