import { localWorkspaceScope } from "./agent-space-catalog.js";
import { Injectable, Inject } from "@nestjs/common";
import type { AgentSpaceRole } from "@orbit/runtime-contracts";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { requireTenantContext } from "../identity/tenant-context.js";
import { personalTenantId } from "../identity/organization-claims.js";

/** 空间 API 的受控拒绝。 */
export class AgentSpaceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

type SpaceAction = "read" | "edit" | "manage" | "run";
const actions: Record<AgentSpaceRole, readonly SpaceAction[]> = {
  owner: ["read", "edit", "manage", "run"],
  viewer: ["read"],
  editor: ["read", "edit"],
  runner: ["read", "run"],
};

/** 每次访问同时校验签名账号、issuer、空间和当前成员角色。 */
@Injectable()
export class AgentSpaceAccess {
  constructor(@Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase) {}

  actor() {
    if (!this.storage.isTenantScoped) return { issuer: localWorkspaceScope[0], subject: localWorkspaceScope[1], tenantId: "" };
    const actor = requireTenantContext();
    if (actor.tenantId !== personalTenantId(actor.issuer, actor.subject)) {
      throw new AgentSpaceError(403, "PERSONAL_SCOPE_REQUIRED", "请选择个人工作台。");
    }
    return actor;
  }

  require(id: string, action: SpaceAction) {
    const actor = this.actor();
    const row = this.storage.database.prepare(`
      select s.id, s.owner, s.name, case when s.owner = ? then 'owner' else m.role end as role
      from agent_spaces s left join agent_space_members m
        on m.issuer = s.issuer and m.space_id = s.id and m.subject = ?
      where s.issuer = ? and s.id = ? and s.organization_id is null and (s.owner = ? or m.subject is not null)
    `).get(actor.subject, actor.subject, actor.issuer, id, actor.subject) as
      { id: string; owner: string; name: string; role: AgentSpaceRole } | undefined;
    if (!row) throw new AgentSpaceError(404, "SPACE_NOT_FOUND", "空间不存在。");
    if (!actions[row.role].includes(action)) throw new AgentSpaceError(403, "SPACE_PERMISSION_DENIED", "空间角色无权执行此操作。");
    return { ...row, actor };
  }
}
