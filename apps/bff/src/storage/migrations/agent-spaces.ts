import type Database from "better-sqlite3";

/** 个人空间及其成员、文件和运行。文件正文与产物索引在同一事务内提交。 */
export function migrateAgentSpaces(database: Database.Database) {
  database.transaction(() => {
    database.exec(`
      create table agent_spaces (
        issuer text not null, id text not null, owner text not null, name text not null,
        primary key (issuer,id)
      );
      create index agent_spaces_owner on agent_spaces(issuer,owner);
      create table agent_space_members (
        issuer text not null, space_id text not null, subject text not null,
        role text not null check(role in ('viewer','editor','runner')),
        primary key(issuer,space_id,subject),
        foreign key(issuer,space_id) references agent_spaces(issuer,id)
      );
      create table agent_space_agents (
        issuer text not null, space_id text not null, version_id text not null, name text not null, version integer not null,
        primary key(issuer,space_id,version_id),
        foreign key(issuer,space_id) references agent_spaces(issuer,id)
      );
      create table agent_space_runs (
        issuer text not null, space_id text not null, id text not null, subject text not null, version_id text not null,
        inputs text not null, request_hash text not null, status text not null check(status in ('running','waiting','succeeded','failed')),
        output_id text, delete_id text, error text, created_at integer not null,
        primary key(issuer,space_id,id),
        foreign key(issuer,space_id) references agent_spaces(issuer,id)
      );
      create table agent_space_files (
        issuer text not null, space_id text not null, id text not null, name text not null,
        csv blob not null, trashed integer not null default 0 check(trashed in (0,1)), run_id text, changed_by text not null,
        primary key(issuer,space_id,id),
        foreign key(issuer,space_id) references agent_spaces(issuer,id),
        foreign key(issuer,space_id,run_id) references agent_space_runs(issuer,space_id,id)
      );
    `);
    database.prepare("insert into schema_migrations(version,applied_at) values(18,?)").run(Date.now());
  })();
}
