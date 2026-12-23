import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { migrateOrganizationSkills } from "../../../../src/storage/migrations/organization-skills.js";
import { migrateSkillLifecycle } from "../../../../src/storage/migrations/skill-lifecycle.js";
import { migratePlatformSkillAudit } from "../../../../src/storage/migrations/platform-skill-audit.js";
import { migrateOrganizationSkillDrafts } from "../../../../src/storage/migrations/organization-skill-drafts.js";

it("旧组织草稿升级后可编辑和放弃，现存发布、公共和已退出活跃状态的版本保留保护", () => {
  const db = new Database(":memory:");
  try {
    db.exec(`create table schema_migrations(version integer primary key,applied_at integer);
      create table agent_profiles(issuer text,tenant_id text,profile_json text);
      create table agent_versions(issuer text,tenant_id text,snapshot_json text);`);
    migrateOrganizationSkills(db);
    migrateSkillLifecycle(db);
    migratePlatformSkillAudit(db);
    const insert = db.prepare(`insert into organization_skill_versions
      (issuer,tenant_id,reference,skill_id,version,name,package_sha256,package_json,bytes,created_by,created_at,published_at,state,revision)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const [reference, version, published, state] of [
      ["draft", "1.0.0", null, "active"], ["published", "2.0.0", 2, "active"],
      ["withdrawn", "3.0.0", null, "withdrawn"], ["public", "1.0.0", 2, "active"],
    ]) {
      const organization = reference !== "public";
      insert.run(organization ? "https://id.example" : "", organization ? "alpha" : "", reference,
        "guide", version, "Guide", "a".repeat(64), '{"files":[]}', 12, organization ? "alice" : "platform", 1, published, state, 3);
    }
    const select = db.prepare("select * from organization_skill_versions where reference=?");
    const published = select.get("published");
    migrateOrganizationSkillDrafts(db);
    expect(select.get("published")).toEqual(published);
    const update = db.prepare("update organization_skill_versions set name='Revised',revision=4 where reference=?");
    const discard = db.prepare("delete from organization_skill_versions where reference=?");
    for (const reference of ["published", "withdrawn", "public"]) {
      expect(() => update.run(reference)).toThrow(/immutable/);
      expect(() => discard.run(reference)).toThrow(/immutable/);
    }
    expect(update.run("draft").changes).toBe(1);
    expect(select.get("draft")).toMatchObject({ version: "1.0.0", name: "Revised", revision: 4 });
    expect(discard.run("draft").changes).toBe(1);
  } finally { db.close(); }
});
