import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { AgentSpace, AgentSpaceBinding, AgentSpaceMember } from "@orbit/runtime-contracts";
import { runWithTenant } from "../identity/tenant-context.js";
import { personalTenantId } from "../identity/organization-claims.js";
import { AGENT_VERSION_REPOSITORY, type AgentVersionRepository } from "../agents/agent-version.repository.js";
import { SopDatabase } from "../storage/sop-database.js";
import { AgentSpaceAccess, AgentSpaceError } from "./agent-space-access.js";
import { spaceText } from "./agent-space-input.js";
import { AgentSpaceFiles } from "./agent-space-files.js";
import { AgentSpaceRuns } from "./agent-space-runs.js";

/** 个人空间、成员和固定发布版本的管理规则。 */
@Injectable()
export class AgentSpacesService {
  constructor(@Inject(SopDatabase) private readonly storage: SopDatabase,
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
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => key !== "name")) {
      throw new AgentSpaceError(400, "SPACE_INPUT_INVALID", "个人空间创建只接受名称。");
    }
    const name = spaceText(input.name, 80);
    const id = randomUUID();
    return this.storage.database.transaction(() => {
      const count = this.storage.database.prepare("select count(*) from agent_spaces where issuer=? and owner=?").pluck().get(issuer, subject) as number;
      if (count >= 20) throw new AgentSpaceError(429, "SPACE_COUNT_LIMIT", "个人空间已达 20 个。");
      this.storage.database.prepare("insert into agent_spaces values (?,?,?,?)").run(issuer, id, subject, name);
      return { id, name, role: "owner" as const };
    }).immediate();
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
    return { ...space, members, agents, files, runs: this.runs.list(actor.issuer, id) };
  }

  member(id: string, input: Record<string, unknown>) {
    const { actor, owner } = this.access.require(id, "manage");
    const subject = spaceText(input.subject, 200);
    const { role } = input;
    if (subject === owner || role !== null && role !== "editor" && role !== "runner" && role !== "viewer") {
      throw new AgentSpaceError(400, "SPACE_MEMBER_INVALID", "请选择有效的成员角色。");
    }
    const db = this.storage.database;
    if (role === null) db.prepare("delete from agent_space_members where issuer=? and space_id=? and subject=?").run(actor.issuer, id, subject);
    else db.transaction(() => {
      const count = db.prepare("select count(*) from agent_space_members where issuer=? and space_id=? and subject<>?").pluck().get(actor.issuer, id, subject) as number;
      if (count >= 20) throw new AgentSpaceError(429, "SPACE_MEMBER_LIMIT", "空间成员已达 20 人。");
      db.prepare("insert into agent_space_members values (?,?,?,?) on conflict (issuer,space_id,subject) do update set role=excluded.role")
        .run(actor.issuer, id, subject, role);
    }).immediate();
    return { subject, role };
  }

  bind(id: string, input: Record<string, unknown>) {
    const { actor, owner } = this.access.require(id, "manage");
    const versionId = spaceText(input.versionId, 64);
    const version = runWithTenant({ issuer: actor.issuer, subject: owner, tenantId: personalTenantId(actor.issuer, owner) }, () => this.versions.getById(versionId));
    if (!version) throw new AgentSpaceError(404, "SPACE_AGENT_NOT_FOUND", "此发布版本不属于空间所有者。");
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
    this.storage.database.prepare("delete from agent_space_agents where issuer=? and space_id=? and version_id=?").run(actor.issuer, id, versionId);
    return { versionId };
  }
}
