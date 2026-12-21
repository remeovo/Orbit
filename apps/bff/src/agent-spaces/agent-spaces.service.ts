import { invalidateUnauthorizedSpaceRuns } from "./agent-space-run-invalidation.js";
import { Inject, Injectable } from "@nestjs/common";
import type { AgentSpace, AgentSpaceBinding } from "@orbit/runtime-contracts";
import { runWithTenant } from "../identity/tenant-context.js";
import { personalTenantId } from "../identity/organization-claims.js";
import { AGENT_VERSION_REPOSITORY, type AgentVersionRepository } from "../agents/agent-version.repository.js";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { AgentSpaceAccess, AgentSpaceError } from "./agent-space-access.js";
import { spaceText } from "./agent-space-input.js";
import { createAgentSpace, listSpaceMembers, writeSpaceMember } from "./agent-space-catalog.js";
import { AgentSpaceFiles } from "./agent-space-files.js";
import { AgentSpaceRuns } from "./agent-space-runs.js";

/** 个人空间、成员和固定发布版本的管理规则。 */
@Injectable()
export class AgentSpacesService {
  constructor(@Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase,
    @Inject(AGENT_VERSION_REPOSITORY) private readonly versions: AgentVersionRepository,
    @Inject(AgentSpaceAccess) private readonly access: AgentSpaceAccess,
    @Inject(AgentSpaceFiles) private readonly files: AgentSpaceFiles,
    @Inject(AgentSpaceRuns) private readonly runs: AgentSpaceRuns) {}

  list() {
    const { issuer, subject } = this.access.actor();
    return this.storage.database.prepare(
      "select id,name,'owner' as role from agent_spaces where issuer=? and owner=? and organization_id is null union all " +
      "select s.id,s.name,m.role from agent_space_members m join agent_spaces s on s.issuer=m.issuer and s.id=m.space_id where m.issuer=? and m.subject=? and s.organization_id is null order by name,id",
    ).all(issuer, subject, issuer, subject) as AgentSpace[];
  }

  create(input: Record<string, unknown>): AgentSpace {
    const { issuer, subject } = this.access.actor();
    return createAgentSpace(this.storage.database, issuer, subject, input);
  }

  detail(id: string, organization = false) {
    const scope = this.access.require(id, "read", organization);
    const { actor, role, name } = scope;
    const db = this.storage.database;
    const members = role === "owner"
      ? listSpaceMembers(db, actor.issuer, id)
      : [];
    const agents = db.prepare("select version_id as versionId,name,version from agent_space_agents where issuer=? and space_id=? order by name,version")
      .all(actor.issuer, id) as AgentSpaceBinding[];
    const files = this.files.list(scope).filter(file => !file.trashed || role === "owner");
    return { id, name, role, ...(scope.organizationId ? { organizationId: scope.organizationId } : {}), members, agents, files, runs: this.runs.list(actor.issuer, id, actor.subject) };
  }

  member(id: string, input: Record<string, unknown>) {
    const { actor, owner } = this.access.require(id, "manage");
    const subject = spaceText(input.subject, 200);
    const { role } = input;
    if (subject === owner || role !== null && role !== "editor" && role !== "runner" && role !== "viewer") {
      throw new AgentSpaceError(400, "SPACE_MEMBER_INVALID", "请选择有效的成员角色。");
    }
    const db = this.storage.database;
    db.transaction(() => {
      writeSpaceMember(db, actor.issuer, id, subject, role);
      invalidateUnauthorizedSpaceRuns(db, actor.issuer, id);
    }).immediate();
    return { subject, role };
  }

  /** 列出可加入当前空间的固定版本。 */
  availableVersions(id: string, organization = false) {
    this.access.require(id, "manage", organization);
    return this.versions.list().filter(version => version.modelId).map(({ id: versionId, name, version }) => ({ versionId, name, version }));
  }

  bind(id: string, input: Record<string, unknown>, organization = false) {
    const { actor, owner } = this.access.require(id, "manage", organization);
    const versionId = spaceText(input.versionId, 64);
    const version = organization || !this.storage.isTenantScoped ? this.versions.getById(versionId) : runWithTenant({ issuer: actor.issuer, subject: owner, tenantId: personalTenantId(actor.issuer, owner) }, () => this.versions.getById(versionId));
    if (!version) throw new AgentSpaceError(404, "SPACE_AGENT_NOT_FOUND", organization ? "此发布版本不属于当前组织。" : "此发布版本不属于空间所有者。");
    if (!version.modelId && (organization || !this.storage.isTenantScoped)) throw new AgentSpaceError(400, "SPACE_AGENT_MODEL_REQUIRED", "请配置模型并发布新的 Agent 版本。");
    const db = this.storage.database;
    db.transaction(() => {
      const count = db.prepare("select count(*) from agent_space_agents where issuer=? and space_id=? and version_id<>?").pluck().get(actor.issuer, id, versionId) as number;
      if (count >= 20) throw new AgentSpaceError(429, "SPACE_AGENT_LIMIT", "空间已加入 20 个发布版本。");
      db.prepare("insert or ignore into agent_space_agents values (?,?,?,?,?)").run(actor.issuer, id, versionId, version.name, version.version);
    }).immediate();
    return { versionId, name: version.name, version: version.version };
  }

  unbind(id: string, versionId: string, organization = false) {
    const { actor } = this.access.require(id, "manage", organization);
    const db = this.storage.database;
    db.transaction(() => {
      db.prepare("delete from agent_space_agents where issuer=? and space_id=? and version_id=?").run(actor.issuer, id, versionId);
      invalidateUnauthorizedSpaceRuns(db, actor.issuer, id);
    }).immediate();
    return { versionId };
  }
}
