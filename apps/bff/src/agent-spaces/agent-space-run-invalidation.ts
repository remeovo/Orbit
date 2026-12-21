import type Database from "better-sqlite3";

/** 在权限变更的事务内封存受影响的运行，重新授权也不能恢复旧运行。 */
export function invalidateUnauthorizedSpaceRuns(db: Database.Database, issuer: string, spaceId: string) {
  db.prepare(`
    with invalidated as materialized (
      select r.id, case
      when not exists (select 1 from agent_spaces s left join agent_space_members m
        on m.issuer=s.issuer and m.space_id=s.id and m.subject=r.subject
        where s.issuer=r.issuer and s.id=r.space_id and
          (m.role='runner' or (s.organization_id is null and s.owner=r.subject) or (s.organization_id is not null and r.requires_runner=0))) then 'SPACE_PERMISSION_DENIED'
      when not exists (select 1 from agent_space_agents a where a.issuer=r.issuer and a.space_id=r.space_id and a.version_id=r.version_id) then 'SPACE_AGENT_REMOVED'
      when exists (select 1 from json_each(r.inputs) i left join agent_space_files f
        on f.issuer=r.issuer and f.space_id=r.space_id and f.id=i.value where f.id is null or f.trashed=1) then 'SPACE_FILE_NOT_FOUND'
      else null end as code
      from agent_space_runs r where r.issuer=@issuer and r.space_id=@spaceId and r.status='running'
    )
    update agent_space_runs set status='failed', error=(select code from invalidated where id=agent_space_runs.id)
    where issuer=@issuer and space_id=@spaceId and id in (select id from invalidated where code is not null)`).run({ issuer, spaceId });
}
