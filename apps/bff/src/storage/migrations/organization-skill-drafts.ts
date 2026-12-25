import type Database from "better-sqlite3";

/** 仅活跃的组织草稿可改正文或释放版本号，已发布版本仍由 SQLite 保护。 */
export function migrateOrganizationSkillDrafts(database: Database.Database) {
  database.transaction(() => {
    database.exec(`
      drop trigger organization_skill_immutable;
      drop trigger organization_skill_no_delete;
      create trigger organization_skill_immutable before update on organization_skill_versions
        when new.issuer<>old.issuer or new.tenant_id<>old.tenant_id or new.reference<>old.reference
          or new.skill_id<>old.skill_id or new.version<>old.version or new.created_by<>old.created_by or new.created_at<>old.created_at
          or (old.published_at is not null and new.published_at is not old.published_at)
          or (new.published_at is not null and new.published_at<new.created_at)
          or new.revision<>old.revision+1
          or old.state='reclaimed'
          or (old.state='withdrawn' and new.state not in ('withdrawn','reclaimed'))
          or (old.state='active' and new.state='reclaimed')
          or ((new.name<>old.name or new.package_sha256<>old.package_sha256
            or (new.state<>'reclaimed' and (new.package_json<>old.package_json or new.bytes<>old.bytes)))
            and not (old.issuer<>'' and old.published_at is null and new.published_at is null
              and old.state='active' and new.state='active'))
        begin select raise(abort,'skill version identity or transition is immutable'); end;
      create trigger organization_skill_no_delete before delete on organization_skill_versions
        when old.issuer='' or old.published_at is not null or old.state<>'active'
        begin select raise(abort,'skill version identity is immutable'); end;
      create trigger if not exists organization_skill_discard_references before delete on organization_skill_versions
        when exists(select 1 from agent_profiles p, json_each(p.profile_json,'$.skills') b
            where p.issuer=old.issuer and p.tenant_id=old.tenant_id and json_extract(b.value,'$.skillId')=old.reference)
          or exists(select 1 from agent_versions v, json_each(v.snapshot_json,'$.skillPolicy.bindings') b
            where v.issuer=old.issuer and v.tenant_id=old.tenant_id and json_extract(b.value,'$.skillId')=old.reference)
        begin select raise(abort,'skill draft is referenced'); end;
    `);
    database.prepare("insert or ignore into schema_migrations(version,applied_at) values (?,?)").run(28, Date.now());
  })();
}
