import type Database from "better-sqlite3";

/** 在空间授权变更事务内封存尚未提交产物的文件运行。重新授权不会重开旧运行。 */
export function invalidateSpaceWorkflowData(db: Database.Database, issuer: string, spaceId: string) {
  db.prepare(`update agent_space_workflow_data as d set invalidated=1,next_check_at=0
    where d.issuer=? and d.space_id=? and d.invalidated=0 and d.output_id is null and (
      (d.requires_runner=1 and not exists (select 1 from agent_space_members m
        where m.issuer=d.issuer and m.space_id=d.space_id and m.subject=d.subject and m.role='runner'))
      or not exists (select 1 from agent_space_workflows b where b.issuer=d.issuer and b.tenant_id=d.tenant_id
        and b.space_id=d.space_id and b.version_id=d.version_id)
      or exists (select 1 from json_each(d.input_ids) i
        left join agent_space_files f on f.issuer=d.issuer and f.space_id=d.space_id and f.id=i.value
        where f.id is null or f.trashed=1)
    )`).run(issuer, spaceId);
}
