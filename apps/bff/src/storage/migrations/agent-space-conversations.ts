import type Database from "better-sqlite3";

/** Optional ownership of existing conversations. A missing association means an unbound conversation. */
export function migrateAgentSpaceConversations(database: Database.Database) {
  database.transaction(() => {
    database.exec(`
      create table agent_space_conversations (
        issuer text not null, subject text not null, session_id text not null, space_id text not null,
        primary key (issuer,subject,session_id),
        foreign key (issuer,space_id) references agent_spaces(issuer,id)
      );
    `);
    database.prepare("insert into schema_migrations(version,applied_at) values(19,?)").run(Date.now());
  })();
}
