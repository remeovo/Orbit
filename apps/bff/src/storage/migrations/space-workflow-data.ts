import type Database from "better-sqlite3";

/** 保留带文件的运行归属，以及产物与来源运行之间的关联。 */
export function migrateSpaceWorkflowData(db: Database.Database) {
  db.transaction(() => {
    db.exec(`
      alter table agent_space_files add column workflow_run_id text;
      -- 运行快照有保留期，空间归属和产物溯源随文件保留。
      create table agent_space_workflow_data (
        issuer text not null, tenant_id text not null, run_id text not null, space_id text not null,
        version_id text not null, subject text not null, input_ids text not null, output_name text, output_id text, artifact_error text,
        next_check_at integer not null default 0, reconciled integer not null default 0 check (reconciled in (0,1)),
        requires_runner integer not null check (requires_runner in (0,1)),
        invalidated integer not null default 0 check (invalidated in (0,1)),
        primary key (issuer,tenant_id,run_id),
        foreign key (issuer,tenant_id,version_id) references workflow_versions(issuer,tenant_id,id),
        foreign key (issuer,tenant_id,space_id) references agent_spaces(issuer,organization_id,id),
        foreign key (issuer,space_id,output_id) references agent_space_files(issuer,space_id,id)
      );
      create index agent_space_workflow_data_pending on agent_space_workflow_data(next_check_at) where reconciled=0;
      create index agent_space_workflow_data_space on agent_space_workflow_data(issuer,space_id) where invalidated=0 and output_id is null;
    `);
    db.prepare("insert into schema_migrations values (?,?)").run(27, Date.now());
  }).immediate();
}
