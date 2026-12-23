import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkflowDatabase } from "../../../src/storage/workflow-database.js";
import { OrganizationOperationsService } from "../../../src/identity/organization-operations.service.js";
import { runWithOrganizationAuthorization } from "../../../src/identity/organization-authorization.js";
import { verifiedIdentityFromClaims } from "../../../src/identity/organization-claims.js";
import { OrganizationSkillsRepository } from "../../../src/skills/organization-skills.repository.js";
import { OrganizationSkillsService } from "../../../src/skills/organization-skills.service.js";

const databases: WorkflowDatabase[] = [];
afterEach(() => databases.splice(0).forEach((db) => db.onModuleDestroy()));
const as = <T>(roles: string[], operation: () => T, tenant = "alpha", issuer = "https://id.example", sub = "alice") => runWithOrganizationAuthorization(verifiedIdentityFromClaims({
  iss: issuer, sub, organization: { org: { id: tenant } }, orbit_org_roles: { [tenant]: roles },
}), operation);
function textPackage(version = "1.0.0", text = "Only explain the provided material.") {
  return { files: [
    { path: "SKILL.md", content: `---\nname: writing-guide\ndescription: Writing guide\n---\n${text}` },
    { path: "skill.json", content: JSON.stringify({ id: "writing-guide", name: "Writing guide", version, permissions: [] }) },
    { path: "references/guide.md", content: "Reference material." },
  ] };
}
function fixture(scoped = true) {
  const db = new WorkflowDatabase({ workflowDatabasePath: ":memory:", requireTenantContext: scoped }); databases.push(db);
  const repository = new OrganizationSkillsRepository(db);
  const service = new OrganizationSkillsService(repository, new OrganizationOperationsService(db), true);
  return { db, repository, service };
}
describe("组织说明型技能", () => {
  it("组织成员更新同一草稿，旧编辑和发布需要重新读取，发布后固定绑定不漂移", () => {
    const { service, db } = fixture();
    const draft = as(["editor"], () => service.upload(textPackage()));
    const pack = textPackage(draft.version, "Revised instructions.");
    const update = { expectedRevision: draft.revision, package: pack };
    const revised = as(["editor"], () => service.saveDraft(draft.reference, update), "alpha", "https://id.example", "bob");
    expect(revised).toMatchObject({ reference: draft.reference, version: draft.version, revision: 1, published: false });
    expect(revised.packageSha256).not.toBe(draft.packageSha256);
    expect(db.database.prepare("select subject from organization_audit_events where resource_id=? and phase='succeeded'").get(draft.reference)).toEqual({ subject: "bob" });
    expect(as(["viewer"], () => service.download(draft.reference)).files).toContainEqual(pack.files[0]);
    for (const operation of [() => service.saveDraft(draft.reference, update), () => service.discardDraft(draft.reference, { expectedRevision: 0 })]) {
      expect(() => as(["editor"], operation)).toThrowError(expect.objectContaining({ code: "SKILL_REVISION_CONFLICT" }));
    }
    expect(() => as(["publisher"], () => service.publish(draft.reference, { packageSha256: draft.packageSha256, expectedRevision: 0 }))).toThrowError(expect.objectContaining({ statusCode: 409 }));
    const published = as(["publisher"], () => service.publish(revised.reference, { packageSha256: revised.packageSha256, expectedRevision: revised.revision }));
    as(["admin"], () => {
      const bindings = service.bind([draft.reference]);
      expect(bindings[0]?.packageSha256).toBe(revised.packageSha256);
      expect(() => service.saveDraft(draft.reference, { ...update, expectedRevision: published.revision })).toThrowError(expect.objectContaining({ code: "SKILL_STATE_CONFLICT" }));
      expect(() => service.discardDraft(draft.reference, { expectedRevision: published.revision })).toThrowError(expect.objectContaining({ code: "SKILL_STATE_CONFLICT" }));
      expect(() => db.database.prepare("update organization_skill_versions set name='changed', revision=revision+1 where reference=?").run(draft.reference)).toThrow();
      expect(() => db.database.prepare("delete from organization_skill_versions where reference=?").run(draft.reference)).toThrow();
      expect(service.instructions(bindings).join("\n")).toContain("Revised instructions.");
    });
  });
  it("放弃草稿释放版本号，保留审计和旧引用隔离", () => {
    const { service, db } = fixture();
    const draft = as(["editor"], () => service.upload(textPackage()));
    const discard = () => service.discardDraft(draft.reference, { expectedRevision: draft.revision });
    const update = { expectedRevision: draft.revision, package: textPackage() };
    for (const roles of [["viewer"], ["publisher"]]) {
      expect(() => as(roles, discard)).toThrowError(expect.objectContaining({ code: "PERMISSION_DENIED" }));
      expect(() => as(roles, () => service.saveDraft(draft.reference, update))).toThrowError(expect.objectContaining({ code: "PERMISSION_DENIED" }));
    }
    expect(() => as(["editor"], discard, "beta")).toThrowError(expect.objectContaining({ code: "SKILL_NOT_FOUND" }));
    expect(() => as(["editor"], () => service.saveDraft(draft.reference, update), "beta")).toThrowError(expect.objectContaining({ code: "SKILL_NOT_FOUND" }));
    as(["editor"], () => {
      expect(() => service.saveDraft(draft.reference, { ...update, package: textPackage("2.0.0") })).toThrowError(expect.objectContaining({ code: "SKILL_DRAFT_IDENTITY_CONFLICT" }));
      db.database.exec("create trigger fail_draft_audit before insert on organization_audit_events when new.phase='succeeded' begin select raise(abort,'audit unavailable'); end;");
      expect(() => service.saveDraft(draft.reference, { ...update, package: textPackage(draft.version, "new text") })).toThrow();
      expect(() => discard()).toThrow();
      expect(service.get(draft.reference).packageSha256).toBe(draft.packageSha256);
      db.database.exec("drop trigger fail_draft_audit");
      db.database.prepare("insert into agent_profiles values(?,?,?,?,?,?,?)").run("https://id.example", "alpha", "legacy-agent", 0, JSON.stringify({ skills: [{ skillId: draft.reference }] }), 1, 1);
      expect(() => discard()).toThrowError(expect.objectContaining({ code: "SKILL_REFERENCED" }));
      db.database.prepare("delete from agent_profiles where id='legacy-agent'").run();
      discard();
      expect(() => service.download(draft.reference)).toThrowError(expect.objectContaining({ code: "SKILL_NOT_FOUND" }));
      expect(() => discard()).toThrowError(expect.objectContaining({ code: "SKILL_NOT_FOUND" }));
      const replacement = service.upload(textPackage());
      expect(replacement.version).toBe(draft.version);
      expect(replacement.reference).not.toBe(draft.reference);
    });
    expect(db.database.prepare("select resource_id, detail_json from organization_audit_events where phase='succeeded' and resource_id=?").all(draft.reference)).toEqual([
      { resource_id: draft.reference, detail_json: JSON.stringify({ mutation: "skill.draft.discard" }) },
    ]);
  });
  it("上传/发布/使用权限分离，未发布不可绑定，跨组织与 issuer 不可读下载或绑定", () => {
    const { service } = fixture();
    const draft = as(["editor"], () => service.upload(textPackage()));
    expect(draft).toMatchObject({ scope: "organization", published: false, createdBy: "alice" });
    expect(() => as(["viewer"], () => service.upload(textPackage()))).toThrow();
    expect(() => as(["editor"], () => service.publish(draft.reference, { packageSha256: draft.packageSha256 }))).toThrow();
    expect(() => as(["editor"], () => service.bind([draft.reference]))).toThrow(/未发布/);
    const published = as(["publisher"], () => service.publish(draft.reference, { packageSha256: draft.packageSha256 }));
    expect(published.published).toBe(true);
    expect(as(["editor"], () => service.bind([draft.reference]))).toEqual([expect.objectContaining({ skillId: draft.reference, packageSha256: draft.packageSha256, version: "1.0.0" })]);
    expect(() => as(["viewer"], () => service.bind([draft.reference]))).toThrow();
    for (const [tenant, issuer] of [["beta", "https://id.example"], ["alpha", "https://other.example"]]) {
      expect(as(["admin"], () => service.list({}), tenant, issuer).items).toEqual([]);
      expect(() => as(["admin"], () => service.get(draft.reference), tenant, issuer)).toThrow(/不存在/);
      expect(() => as(["admin"], () => service.download(draft.reference), tenant, issuer)).toThrow(/不存在/);
      expect(() => as(["admin"], () => service.bind([draft.reference]), tenant, issuer)).toThrow(/不存在/);
    }
    expect(() => as(["admin"], () => service.upload({ ...textPackage(), scope: "public", createdBy: "forged" }))).toThrow();
  });
  it("不可覆盖版本，相同内容重试相同引用，绑定固定内容，数据库禁止篡改，审计失败回滚", () => {
    const { service, db } = fixture();
    as(["admin"], () => {
      const one = service.upload(textPackage()); service.publish(one.reference, { packageSha256: one.packageSha256 });
      expect(service.upload(textPackage()).reference).toBe(one.reference);
      expect(() => service.upload(textPackage("1.0.0", "changed"))).toThrow(/版本/);
      const two = service.upload(textPackage("2.0.0", "new instructions")); service.publish(two.reference, { packageSha256: two.packageSha256 });
      const bindings = service.bind([one.reference]);
      expect(service.instructions(bindings).join("\n")).toContain("Only explain");
      expect(service.instructions(bindings).join("\n")).not.toContain("new instructions");
      expect(() => service.instructions([{ ...bindings[0]!, packageSha256: "0".repeat(64) }])).toThrow();
      expect(() => db.database.prepare("update organization_skill_versions set package_json='{}'").run()).toThrow();
      db.database.exec("create trigger fail_skill_audit before insert on organization_audit_events when new.phase='succeeded' begin select raise(abort,'audit unavailable'); end;");
      expect(() => service.upload(textPackage("3.0.0"))).toThrow();
      expect(service.list({}).items).toHaveLength(2);
    });
  });
  it("拒绝路径别名、脚本、链接条目、未知字段、文件/目录冲突、非法文本和超额包", () => {
    const { service } = fixture();
    as(["admin"], () => {
      for (const path of ["../escape.md", "/tmp/escape.md", "a/../b.md", "a/./b.md", "a//b.md", "a\\b.md", "scripts/run.sh", ".env", "run.py", "a\u0000.md", "C:/file.md", "a%2fb.md", "a%252fb.md", "Scripts/run.py", "Scripts/notes.md", "scripts/notes.md", "Ａ.md"]) {
        const input = textPackage(); input.files.push({ path, content: "x" }); expect(() => service.upload(input), path).toThrow();
      }
      const linked = textPackage(); Object.assign(linked.files[2]!, { type: "symlink", target: "/etc/passwd" }); expect(() => service.upload(linked)).toThrow();
      const conflict = textPackage(); conflict.files.push({ path: "references/guide.md/child.txt", content: "x" }); expect(() => service.upload(conflict)).toThrow();
      const duplicate = textPackage(); duplicate.files.push({ ...duplicate.files[2]! }); expect(() => service.upload(duplicate)).toThrow();
      const casing = textPackage(); casing.files.push({ path: "references/GUIDE.md", content: "case collision" }); expect(() => service.upload(casing)).toThrow();
      const unicode = textPackage(); unicode.files[2]!.content = "\ud800"; expect(() => service.upload(unicode)).toThrow();
      const binary = textPackage(); binary.files[2]!.content = "\u0000"; expect(() => service.upload(binary)).toThrow();
      const huge = textPackage(); huge.files[2]!.content = "x".repeat(9000); expect(() => service.upload(huge)).toThrow();
      const permissions = textPackage(); permissions.files[1]!.content = JSON.stringify({ id: "writing-guide", name: "Writing", version: "1.0.0", permissions: ["bash"] }); expect(() => service.upload(permissions)).toThrow();
      const excessive = textPackage(); excessive.files.push(...Array.from({ length: 32 }, (_, n) => ({ path: `ref-${n}.txt`, content: "x" }))); expect(() => service.upload(excessive)).toThrow();
    });
  });
  it("保留 ZIP 中的许可文件和带点文本路径，绑定时只加载业务文本", () => {
    const { service } = fixture();
    as(["admin"], () => {
      const input = textPackage();
      input.files.push(
        { path: "LICENSE", content: "Legal terms." },
        { path: "LICENSE.md", content: "Existing text instructions." },
        { path: "references/guide.v1.MD", content: "Dotted reference. 中文" },
      );
      const item = service.upload(input);
      service.publish(item.reference, { packageSha256: item.packageSha256 });
      expect(service.download(item.reference).files).toEqual(expect.arrayContaining(input.files));
      const [instructions] = service.instructions(service.bind([item.reference]));
      expect(instructions).toContain("Dotted reference.");
      expect(instructions).toContain("Existing text instructions.");
      expect(instructions).not.toContain("Legal terms.");
      expect(service.get(item.reference).contextBytes).toBe(Buffer.byteLength(instructions!));
    });
  });
  it("按实际模型文本接受 3,500 字节并拒绝多一个字节的版本", () => {
    const { service } = fixture();
    as(["admin"], () => {
      const baseline = service.upload(textPackage("1.0.0", "x"));
      const padding = 3_500 - service.get(baseline.reference).contextBytes!;
      const exact = service.upload(textPackage("2.0.0", "x".repeat(padding + 1)));
      const excess = service.upload(textPackage("3.0.0", "x".repeat(padding + 2)));
      for (const item of [exact, excess]) service.publish(item.reference, { packageSha256: item.packageSha256 });
      const [instruction] = service.instructions(service.bind([exact.reference]));
      expect(Buffer.byteLength(instruction!)).toBe(3_500);
      expect(service.get(excess.reference).contextBytes).toBe(3_501);
      expect(() => service.instructions(service.bind([excess.reference]))).toThrowError(expect.objectContaining({ code: "SKILL_CONTEXT_LIMIT" }));
    });
  });
  it("上下文、绑定数、分页和组织存储上限明确拒绝，其他组织保有独立额度", () => {
    const { service, db } = fixture();
    as(["admin"], () => {
      const one = service.upload(textPackage()); service.publish(one.reference, { packageSha256: one.packageSha256 });
      const large = service.upload(textPackage("2.0.0", "a".repeat(4000))); service.publish(large.reference, { packageSha256: large.packageSha256 });
      expect(() => service.instructions(service.bind([large.reference]))).toThrow(/上下文/);
      expect(() => service.bind(Array(5).fill(one.reference))).toThrow();
      expect(() => service.bind([one.reference, one.reference])).toThrow();
      expect(() => service.bind(["local-skill"])).toThrow();
      const first = service.list({ limit: 1 }); const second = service.list({ limit: 1, cursor: first.nextCursor });
      expect(first.items[0]!.reference).not.toBe(second.items[0]!.reference); expect(second.nextCursor).toBeUndefined();
      expect(() => service.list({ limit: 101 })).toThrow();
      expect(() => service.list({ scope: "another-tenant" })).toThrow();
      const row = db.database.prepare("select * from organization_skill_versions limit 1").get() as Record<string, unknown>;
      const insert = db.database.prepare(`insert into organization_skill_versions(${Object.keys(row).join(",")}) values (${Object.keys(row).map(() => "?").join(",")})`);
      db.database.transaction(() => {
        for (let n = 0; n < 998; n++) insert.run(...Object.values({ ...row, reference: `org-skill:quota-${n}`, version: `0.0.${n}` }));
      })();
      expect(() => service.upload(textPackage("3.0.0"))).toThrowError(expect.objectContaining({ statusCode: 429 }));
    });
    expect(as(["admin"], () => service.upload(textPackage()), "beta").published).toBe(false);
  });
  it("先按组织、关键词和发布状态筛选，再使用固定引用分页", () => {
    const { service } = fixture();
    const foreign = as(["admin"], () => service.upload(textPackage()), "beta");
    as(["admin"], () => {
      const one = service.upload(textPackage());
      const two = service.upload(textPackage("2.0.0"));
      service.publish(one.reference, { packageSha256: one.packageSha256 });
      expect(service.list({ query: " WRITING ", status: "published", limit: 1 })).toEqual({ items: [expect.objectContaining({ reference: one.reference })] });
      expect(service.list({ query: "2.0.0", status: "draft" }).items).toEqual([two]);
      expect(service.list({ skillId: "unknown-guide" }).items).toEqual([]);
      const first = service.list({ skillId: "writing-guide", limit: 1 });
      const second = service.list({ skillId: "writing-guide", limit: 1, cursor: first.nextCursor });
      expect([...first.items, ...second.items].map(item => item.reference).sort()).toEqual([one.reference, two.reference].sort());
      expect([...first.items, ...second.items]).not.toContainEqual(foreign);
      for (const query of [{ query: ["writing"] }, { query: "a".repeat(81) }, { status: "constructor" }, { skillId: "../writing" }]) {
        expect(() => service.list(query)).toThrowError(expect.objectContaining({ code: "SKILL_PAGE_INVALID" }));
      }
    });
  });
  it("畸形分页参数和发布 hash 类型明确返回 400，不隐式转换为其他目录或冲突", () => {
    const { service } = fixture();
    as(["admin"], () => {
      const skill = service.upload(textPackage());
      for (const query of [{ scope: ["public"] }, { scope: {} }, { limit: [1] }, { limit: true }, { cursor: [] }]) {
        expect(() => service.list(query), JSON.stringify(query)).toThrowError(expect.objectContaining({ statusCode: 400, code: "SKILL_PAGE_INVALID" }));
      }
      for (const hash of [[skill.packageSha256], { value: skill.packageSha256 }, true]) {
        expect(() => service.publish(skill.reference, { packageSha256: hash })).toThrowError(expect.objectContaining({ statusCode: 400, code: "SKILL_INPUT_INVALID" }));
      }
      expect(service.get(skill.reference).published).toBe(false);
    });
  });
  it("文本文件只保存于产品库，重启和备份恢复保持哈希与组织归属，不生成安装目录", async () => {
    const root = await mkdtemp(join(tmpdir(), "orbit-m4-skill-storage-"));
    let database: WorkflowDatabase | undefined;
    try {
      database = new WorkflowDatabase({ workflowDataRoot: root, requireTenantContext: true });
      let service = new OrganizationSkillsService(new OrganizationSkillsRepository(database), new OrganizationOperationsService(database), true);
      const original = as(["admin"], () => {
        const skill = service.upload(textPackage()); service.publish(skill.reference, { packageSha256: skill.packageSha256 }); return skill;
      });
      expect((await readdir(root)).every((name) => /^workflows\.sqlite(?:-wal|-shm)?$/.test(name))).toBe(true);
      database.onModuleDestroy();
      database = new WorkflowDatabase({ workflowDataRoot: root, requireTenantContext: true });
      service = new OrganizationSkillsService(new OrganizationSkillsRepository(database), new OrganizationOperationsService(database), true);
      as(["admin"], () => {
        expect(service.get(original.reference)).toMatchObject({ published: true, packageSha256: original.packageSha256 });
        expect(service.download(original.reference).files).toContainEqual({ path: "references/guide.md", content: "Reference material." });
      });
      expect(() => as(["admin"], () => service.download(original.reference), "beta")).toThrowError(expect.objectContaining({ code: "SKILL_NOT_FOUND" }));
      database.onModuleDestroy();
      // 平台维护模式做整库备份/恢复；租户 HTTP 没有这些权限。
      database = new WorkflowDatabase({ workflowDataRoot: root });
      const backup = await database.backup("m4-text-files");
      await database.restore(backup);
      const repository = new OrganizationSkillsRepository(database);
      expect(as(["admin"], () => repository.read(original.reference).summary.packageSha256)).toBe(original.packageSha256);
      expect((await readdir(root)).sort()).toEqual(["backups", "workflows.sqlite", "workflows.sqlite-shm", "workflows.sqlite-wal"]);
    } finally { database?.onModuleDestroy(); await rm(root, { recursive: true, force: true }); }
  });
  it("公共包仅平台维护，本组织同名包不覆盖公共引用；默认关闭时不能绑定或注入技能", () => {
    const { repository, db } = fixture(false);
    const published = repository.importPublic(textPackage());
    expect(repository.importPublic(textPackage()).reference).toBe(published.reference);
    const reader = fixture();
    // 复制平台记录模拟离线维护后的数据库；生产不提供该写入 HTTP。
    const row = db.database.prepare("select * from organization_skill_versions").get() as Record<string, unknown>;
    reader.db.database.prepare(`insert into organization_skill_versions(${Object.keys(row).join(",")}) values (${Object.keys(row).map(() => "?").join(",")})`).run(...Object.values(row));
    as(["admin"], () => {
      expect(reader.service.list({ scope: "public" }).items).toHaveLength(1);
      const privateSkill = reader.service.upload(textPackage()); expect(privateSkill.reference).not.toBe(published.reference);
      expect(reader.service.bind([published.reference])[0]?.registrySource).toBe("official");
      expect(() => reader.repository.importPublic(textPackage())).toThrow();
      const disabled = new OrganizationSkillsService(reader.repository, new OrganizationOperationsService(reader.db), false);
      expect(() => disabled.bind([published.reference])).toThrow();
      expect(disabled.instructions([])).toEqual([]);
    });
  });
});
