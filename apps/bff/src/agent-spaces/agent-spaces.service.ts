import { invalidateUnauthorizedSpaceRuns } from "./agent-space-run-invalidation.js";
import { Inject, Injectable } from "@nestjs/common";
import type { AgentSpace, AgentSpaceBinding, AgentSpaceMember } from "@orbit/runtime-contracts";
import { runWithTenant } from "../identity/tenant-context.js";
import { personalTenantId } from "../identity/organization-claims.js";
import { AGENT_VERSION_REPOSITORY, type AgentVersionRepository } from "../agents/agent-version.repository.js";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { AgentSpaceAccess, AgentSpaceError } from "./agent-space-access.js";
import { spaceText } from "./agent-space-input.js";
import { createAgentSpace } from "./agent-space-catalog.js";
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
      "select id,name,'owner' as role from agent_spaces where issuer=? and owner=? union all " +
      "select s.id,s.name,m.role from agent_space_members m join agent_spaces s on s.issuer=m.issuer and s.id=m.space_id where m.issuer=? and m.subject=? order by name,id",
    ).all(issuer, subject, issuer, subject) as AgentSpace[];
  }

  create(input: Record<string, unknown>): AgentSpace {
    const { issuer, subject } = this.access.actor();
    return createAgentSpace(this.storage.database, issuer, subject, input);
  }

  detail(id: string) {
    const { actor, owner: _owner, ...space } = this.access.require(id, "read");
    const db = this.storage.database;
    const members = space.role === "owner"
      ? db.prepare("select subject,role from agent_space_members where issuer=? and space_id=? order by subject").all(actor.issuer, id) as AgentSpaceMember[]
      : [];
    const agents = db.prepare("select version_id as versionId,name,version from agent_space_agents where issuer=? and space_id=? order by name,version")
      .all(actor.issuer, id) as AgentSpaceBinding[];
    const files = this.files.list({ ...space, actor, owner: _owner }).filter(file => !file.trashed || space.role === "owner");
    return { ...space, members, agents, files, runs: this.runs.list(actor.issuer, id, actor.subject) };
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
      if (role === null) db.prepare("delete from agent_space_members where issuer=? and space_id=? and subject=?").run(actor.issuer, id, subject);
      else {
        const count = db.prepare("select count(*) from agent_space_members where issuer=? and space_id=? and subject<>?").pluck().get(actor.issuer, id, subject) as number;
        if (count >= 20) throw new AgentSpaceError(429, "SPACE_MEMBER_LIMIT", "空间成员已达 20 人。");
        db.prepare("insert into agent_space_members values (?,?,?,?) on conflict (issuer,space_id,subject) do update set role=excluded.role")
          .run(actor.issuer, id, subject, role);
      }
      invalidateUnauthorizedSpaceRuns(db, actor.issuer, id);
    }).immediate();
    return { subject, role };
  }

  /** 列出可加入当前空间的固定版本。 */
  availableVersions(id: string) {
    this.access.require(id, "manage");
    return this.versions.list().filter(version => version.modelId).map(({ id: versionId, name, version }) => ({ versionId, name, version }));
  }

  bind(id: string, input: Record<string, unknown>) {
    const { actor, owner } = this.access.require(id, "manage");
    const versionId = spaceText(input.versionId, 64);
    const version = !this.storage.isTenantScoped ? this.versions.getById(versionId) : runWithTenant({ issuer: actor.issuer, subject: owner, tenantId: personalTenantId(actor.issuer, owner) }, () => this.versions.getById(versionId));
    if (!version) throw new AgentSpaceError(404, "SPACE_AGENT_NOT_FOUND", "此发布版本不属于空间所有者。");
    if (!version.modelId && !this.storage.isTenantScoped) throw new AgentSpaceError(400, "SPACE_AGENT_MODEL_REQUIRED", "请配置模型并发布新的 Agent 版本。");
    const db = this.storage.database;
    db.transaction(() => {
      const count = db.prepare("select count(*) from agent_space_agents where issuer=? and space_id=? and version_id<>?").pluck().get(actor.issuer, id, versionId) as number;
      if (count >= 20) throw new AgentSpaceError(429, "SPACE_AGENT_LIMIT", "空间已加入 20 个发布版本。");
      db.prepare("insert or ignore into agent_space_agents values (?,?,?,?,?)").run(actor.issuer, id, versionId, version.name, version.version);
    }).immediate();
    return { versionId, name: version.name, version: version.version };
  }

  unbind(id: string, versionId: string) {
    const { actor } = this.access.require(id, "manage");
    const db = this.storage.database;
    db.transaction(() => {
      db.prepare("delete from agent_space_agents where issuer=? and space_id=? and version_id=?").run(actor.issuer, id, versionId);
      invalidateUnauthorizedSpaceRuns(db, actor.issuer, id);
    }).immediate();
    return { versionId };
  }
}
