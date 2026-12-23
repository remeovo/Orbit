import { randomUUID, createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { currentServiceTenant, requireServiceTenant } from "@orbit/service-auth";
import { formatOrganizationSkillInstruction, type OrganizationSkillDetails, type OrganizationSkillVersion } from "@orbit/runtime-contracts";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { OrganizationSkillError, validateOrganizationSkillPackage } from "./organization-skill-package.js";

const maxStorageBytes = 8_388_608;
const skillReference = /^(?:org|public)-skill:[a-f0-9-]{36}$/;

type DirectoryQuery = Partial<Record<"scope" | "limit" | "cursor" | "query" | "skillId" | "status", unknown>>;
const skillStatusConditions = {
  draft: "state='active' and published_at is null",
  published: "state='active' and published_at is not null",
  disabled: "state='disabled'",
  withdrawn: "state='withdrawn'",
  reclaimed: "state='reclaimed'",
};

type Row = { issuer: string; tenant_id: string; reference: string; skill_id: string; version: string; name: string;
  package_sha256: string; package_json: string; bytes: number; created_by: string; created_at: number; published_at: number | null; state: OrganizationSkillVersion["state"]; revision: number };
function summary(row: Row): OrganizationSkillVersion {
  return { state: row.state, revision: row.revision, reference: row.reference, scope: row.issuer ? "organization" : "public", skillId: row.skill_id, name: row.name, version: row.version,
    packageSha256: row.package_sha256, bytes: row.bytes, published: row.published_at !== null, createdBy: row.created_by, createdAt: row.created_at,
    ...(row.published_at !== null ? { publishedAt: row.published_at } : {}) };
}

/** 组织私有版本与平台公共版本使用不同物理命名空间，永远不回退到本机技能目录。 */
@Injectable()
export class OrganizationSkillsRepository {
  constructor(@Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase) {}
  list(input: DirectoryQuery) {
    if (Object.keys(input).some((key) => !["scope", "limit", "cursor", "query", "skillId", "status"].includes(key))) throw new OrganizationSkillError(400, "SKILL_PAGE_INVALID");
    const scope = input.scope ?? "organization"; const limit = input.limit === undefined ? 50 : Number(input.limit); const cursor = input.cursor ?? "";
    const { query = "", skillId = "", status = "" } = input;
    if (typeof scope !== "string" || !["organization", "public"].includes(scope)
      || input.limit !== undefined && typeof input.limit !== "number" && typeof input.limit !== "string"
      || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || typeof cursor !== "string"
      || typeof query !== "string" || query.length > 80 || /[\u0000-\u001f\u007f]/.test(query)
      || typeof skillId !== "string" || skillId.length > 80 || skillId && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skillId)
      || typeof status !== "string" || status && !Object.hasOwn(skillStatusConditions, status)
      || cursor.length > 60 || cursor && !skillReference.test(cursor)) throw new OrganizationSkillError(400, "SKILL_PAGE_INVALID");
    const tenant = requireServiceTenant();
    const conditions = ["issuer=?", "tenant_id=?", "reference>?"];
    const parameters = [scope === "public" ? "" : tenant.issuer, scope === "public" ? "" : tenant.tenantId, cursor];
    if (scope === "public") conditions.push("published_at is not null");
    const term = query.trim();
    if (term) {
      conditions.push("(instr(lower(name),lower(?))>0 or instr(skill_id,lower(?))>0 or instr(lower(version),lower(?))>0)");
      parameters.push(term, term, term);
    }
    if (skillId) { conditions.push("skill_id=?"); parameters.push(skillId); }
    if (status) conditions.push(skillStatusConditions[status as keyof typeof skillStatusConditions]);
    const rows = this.storage.database.prepare(`select * from organization_skill_versions where ${conditions.join(" and ")} order by reference limit ?`)
      .all(...parameters, limit + 1) as Row[];
    return { items: rows.slice(0, limit).map(summary), ...(rows.length > limit ? { nextCursor: rows[limit - 1]!.reference } : {}) };
  }
  private assertReference(reference: string) {
    if (!skillReference.test(reference)) throw new OrganizationSkillError(404, "SKILL_NOT_FOUND", "技能不存在。");
  }
  private row(reference: string) {
    this.assertReference(reference);
    const tenant = requireServiceTenant(); const publicSkill = reference.startsWith("public-");
    const row = this.storage.database.prepare(`select * from organization_skill_versions where issuer=? and tenant_id=? and reference=?
      ${publicSkill ? "and published_at is not null" : ""}`).get(publicSkill ? "" : tenant.issuer, publicSkill ? "" : tenant.tenantId, reference) as Row | undefined;
    if (!row) throw new OrganizationSkillError(404, "SKILL_NOT_FOUND", "技能不存在。");
    return row;
  }
  /** 离线平台维护读取公共命名空间；租户上下文一律拒绝。 */
  getPublic(reference: string) {
    if (this.storage.isTenantScoped || currentServiceTenant()) throw new OrganizationSkillError(403, "SKILL_PLATFORM_ONLY");
    if (!/^public-skill:[a-f0-9-]{36}$/.test(reference)) throw new OrganizationSkillError(404, "SKILL_NOT_FOUND");
    const row = this.storage.database.prepare("select * from organization_skill_versions where issuer='' and tenant_id='' and reference=?").get(reference) as Row | undefined;
    if (!row) throw new OrganizationSkillError(404, "SKILL_NOT_FOUND");
    return summary(row);
  }
  /** 平台公共目录按引用分页，不进入任何组织命名空间。 */
  listPublic(cursor = "") {
    if (this.storage.isTenantScoped || currentServiceTenant()) throw new OrganizationSkillError(403, "SKILL_PLATFORM_ONLY");
    if (cursor && !/^public-skill:[a-f0-9-]{36}$/.test(cursor)) throw new OrganizationSkillError(400, "SKILL_PAGE_INVALID");
    const rows = this.storage.database.prepare("select * from organization_skill_versions where issuer='' and tenant_id='' and reference>? order by reference limit 101").all(cursor) as Row[];
    return { items: rows.slice(0, 100).map(summary), ...(rows.length > 100 ? { nextCursor: rows[99]!.reference } : {}) };
  }
  get(reference: string) { return summary(this.row(reference)); }
  getDetails(reference: string): OrganizationSkillDetails {
    const row = this.row(reference);
    const version = summary(row);
    if (version.state === "reclaimed") return version;
    return { ...version, contextBytes: Buffer.byteLength(formatOrganizationSkillInstruction(version, this.readPackage(row))) };
  }
  read(reference: string) {
    const row = this.row(reference);
    return { summary: summary(row), package: this.readPackage(row) };
  }
  private readPackage(row: Row) {
    if (row.state === "reclaimed") throw new OrganizationSkillError(410, "SKILL_VERSION_RECLAIMED", "技能正文已回收。");
    if (createHash("sha256").update(row.package_json).digest("hex") !== row.package_sha256) throw new OrganizationSkillError(503, "SKILL_PACKAGE_CORRUPT");
    return JSON.parse(row.package_json) as ReturnType<typeof validateOrganizationSkillPackage>["package"];
  }
  upload(input: unknown) {
    const tenant = requireServiceTenant();
    return this.insert(input, tenant.issuer, tenant.tenantId, tenant.subject, false);
  }
  private requireCurrentDraft(reference: string, revision: number) {
    const current = this.get(reference);
    if (current.scope !== "organization") throw new OrganizationSkillError(403, "SKILL_PLATFORM_ONLY", "公共技能仅由平台维护。");
    if (current.revision !== revision) throw new OrganizationSkillError(409, "SKILL_REVISION_CONFLICT", "技能草稿已更新，请刷新详情后再试。");
    if (current.published || current.state !== "active") throw new OrganizationSkillError(409, "SKILL_STATE_CONFLICT", "只有未发布且可用的草稿可以编辑或放弃。");
    return current;
  }
  /** 用单条条件写入同时校验组织、身份、修订和额度，避免读取后再覆盖。 */
  saveDraft(reference: string, revision: number, input: unknown) {
    this.assertReference(reference);
    const { issuer, tenantId } = requireServiceTenant();
    const { manifest, hash, canonical, bytes } = validateOrganizationSkillPackage(input);
    return this.storage.database.transaction(() => {
      const updated = this.storage.database.prepare(`update organization_skill_versions as draft
        set name=?,package_sha256=?,package_json=?,bytes=?,revision=revision+1
        where issuer=? and tenant_id=? and reference=? and state='active' and published_at is null
          and revision=? and skill_id=? and version=? and package_sha256<>?
          and (select sum(bytes) from organization_skill_versions where issuer=draft.issuer and tenant_id=draft.tenant_id)-draft.bytes+?<=?
        returning *`).get(manifest.name, hash, canonical, bytes, issuer, tenantId, reference, revision, manifest.id, manifest.version, hash, bytes, maxStorageBytes) as Row | undefined;
      if (updated) return summary(updated);
      const current = this.requireCurrentDraft(reference, revision);
      if (current.skillId !== manifest.id || current.version !== manifest.version) throw new OrganizationSkillError(409, "SKILL_DRAFT_IDENTITY_CONFLICT", "草稿的技能 ID 和版本号不可修改。");
      if (current.packageSha256 === hash) return current;
      throw new OrganizationSkillError(429, "SKILL_STORAGE_LIMIT", "组织技能正文已达到存储上限。");
    }).immediate();
  }
  /** 只删除匹配修订的组织草稿，数据库同时检查 Agent 引用。 */
  discardDraft(reference: string, revision: number) {
    this.assertReference(reference);
    const { issuer, tenantId } = requireServiceTenant();
    return this.storage.database.transaction(() => {
      try {
        const result = this.storage.database.prepare(`delete from organization_skill_versions
          where issuer=? and tenant_id=? and reference=? and state='active' and published_at is null and revision=?`)
          .run(issuer, tenantId, reference, revision);
        if (result.changes) return { reference };
      } catch (error) {
        if (error instanceof Error && error.message === "skill draft is referenced") {
          throw new OrganizationSkillError(409, "SKILL_REFERENCED", "技能仍被 Agent 引用，不能放弃。");
        }
        throw error;
      }
      this.requireCurrentDraft(reference, revision);
      throw new OrganizationSkillError(409, "SKILL_STATE_CONFLICT");
    }).immediate();
  }
  publish(reference: string, hash: string, revision?: number) {
    this.assertReference(reference);
    const { issuer, tenantId } = requireServiceTenant();
    return this.storage.database.transaction(() => {
      const updated = this.storage.database.prepare(`update organization_skill_versions set published_at=max(?,created_at),revision=revision+1
        where issuer=? and tenant_id=? and reference=? and state='active' and published_at is null
          and package_sha256=? and (? is null or revision=?) returning *`)
        .get(Date.now(), issuer, tenantId, reference, hash, revision ?? null, revision ?? null) as Row | undefined;
      if (updated) return summary(updated);
      const current = this.get(reference);
      if (current.state !== "active") throw new OrganizationSkillError(409, "SKILL_UNAVAILABLE_FOR_USE", "技能已停用或撤回。");
      if (current.scope !== "organization") throw new OrganizationSkillError(403, "SKILL_PLATFORM_ONLY", "公共技能仅由平台维护。");
      if (current.packageSha256 !== hash) throw new OrganizationSkillError(409, "SKILL_HASH_CONFLICT");
      if (current.published) return current;
      throw new OrganizationSkillError(409, "SKILL_REVISION_CONFLICT", "技能草稿已更新，请刷新详情后再发布。");
    }).immediate();
  }
  /** 平台维护 CLI 专用，无 HTTP 调用路径；租户管理员及受信租户回调均不得调用。 */
  importPublic(input: unknown) {
    if (this.storage.isTenantScoped || currentServiceTenant()) throw new OrganizationSkillError(403, "SKILL_PLATFORM_ONLY");
    return this.insert(input, "", "", "platform", true);
  }
  private insert(input: unknown, issuer: string, tenantId: string, subject: string, publish: boolean) {
    const validated = validateOrganizationSkillPackage(input); const { id, name, version } = validated.manifest;
    return this.storage.database.transaction(() => {
      const existing = this.storage.database.prepare("select * from organization_skill_versions where issuer=? and tenant_id=? and skill_id=? and version=?").get(issuer, tenantId, id, version) as Row | undefined;
      if (existing) {
        if (existing.state === "reclaimed") throw new OrganizationSkillError(409, "SKILL_VERSION_RECLAIMED", "技能版本已回收，不能重新上传。");
        if (existing.package_sha256 !== validated.hash) throw new OrganizationSkillError(409, "SKILL_VERSION_CONFLICT", "技能版本已存在且内容不同。");
        return summary(existing);
      }
      const count = this.storage.database.prepare("select coalesce(sum(state<>'reclaimed'),0) as count,count(*) as identities,coalesce(sum(bytes),0) as bytes from organization_skill_versions where issuer=? and tenant_id=?").get(issuer, tenantId) as { count: number; identities: number; bytes: number };
      if (count.count >= 1000 || count.identities >= 10_000 || count.bytes + validated.bytes > maxStorageBytes) throw new OrganizationSkillError(429, "SKILL_STORAGE_LIMIT");
      const reference = `${issuer ? "org" : "public"}-skill:${randomUUID()}`; const now = Date.now();
      this.storage.database.prepare(`insert into organization_skill_versions
        (issuer,tenant_id,reference,skill_id,version,name,package_sha256,package_json,bytes,created_by,created_at,published_at)
        values (?,?,?,?,?,?,?,?,?,?,?,?)`).run(issuer, tenantId, reference, id, version, name, validated.hash, validated.canonical, validated.bytes, subject, now, publish ? now : null);
      return summary(this.storage.database.prepare("select * from organization_skill_versions where issuer=? and tenant_id=? and reference=?").get(issuer, tenantId, reference) as Row);
    }).immediate();
  }
}
