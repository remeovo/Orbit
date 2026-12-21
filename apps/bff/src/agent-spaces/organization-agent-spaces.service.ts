import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { OrganizationAgentSpace, OrganizationAgentSpaceDetail } from "@orbit/runtime-contracts";
import { currentOrganizationAccess, requireOrganizationPermission } from "../identity/organization-authorization.js";
import { OrganizationOperationsService } from "../identity/organization-operations.service.js";
import { requireTenantContext } from "../identity/tenant-context.js";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { AgentSpaceError } from "./agent-space-access.js";
import { createAgentSpace, listSpaceMembers, writeSpaceMember } from "./agent-space-catalog.js";
import { spaceText } from "./agent-space-input.js";

export const ORGANIZATION_SPACE_MEMBERSHIP = Symbol("organization space membership");
/** Resolves a target user's organization membership from verified server-side identity. */
export type OrganizationSpaceMembership = (issuer: string, organizationId: string, subject: string) => boolean;

/** Organization catalog and resource-level member grants. */
@Injectable()
export class OrganizationAgentSpacesService {
  constructor(@Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase,
    @Inject(OrganizationOperationsService) private readonly operations: OrganizationOperationsService,
    @Inject(ORGANIZATION_SPACE_MEMBERSHIP) private readonly isMember: OrganizationSpaceMembership) {}

  list(): OrganizationAgentSpace[] {
    requireOrganizationPermission("space.read");
    const { issuer, tenantId, subject } = requireTenantContext();
    const canManage = currentOrganizationAccess()?.permissions.includes("space.manage") ? 1 : 0;
    return this.storage.database.prepare(`select s.id,s.name,s.owner as createdBy,s.organization_id as organizationId,
      case when ? then 'owner' else m.role end as role
      from agent_spaces s left join agent_space_members m on m.issuer=s.issuer and m.space_id=s.id and m.subject=?
      where s.issuer=? and s.organization_id=? and (? or m.subject is not null) order by s.name,s.id`)
      .all(canManage, subject, issuer, tenantId, canManage) as OrganizationAgentSpace[];
  }

  create(input: Record<string, unknown>): OrganizationAgentSpace {
    requireOrganizationPermission("space.manage");
    const { issuer, tenantId, subject } = requireTenantContext();
    const spaceId = randomUUID();
    const space = this.operations.mutate({ type: "agent-space", id: spaceId }, "space.create",
      () => createAgentSpace(this.storage.database, issuer, subject, input, { id: tenantId, spaceId }), "space.manage");
    return { ...space, organizationId: tenantId, createdBy: subject };
  }

  detail(id: string): OrganizationAgentSpaceDetail {
    const space = this.requireVisible(id);
    const { issuer } = requireTenantContext();
    const members = space.role === "owner" ? listSpaceMembers(this.storage.database, issuer, id) : [];
    return { ...space, members };
  }

  member(id: string, input: Record<string, unknown>) {
    requireOrganizationPermission("space.manage");
    const { issuer, tenantId } = requireTenantContext();
    this.requireVisible(id);
    const subject = spaceText(input.subject, 200);
    const { role } = input;
    if (role !== null && role !== "editor" && role !== "runner" && role !== "viewer") {
      throw new AgentSpaceError(400, "SPACE_MEMBER_INVALID", "请选择有效的成员角色。");
    }
    if (role !== null && !this.isMember(issuer, tenantId, subject)) {
      throw new AgentSpaceError(404, "SPACE_ORGANIZATION_MEMBER_NOT_VERIFIED", "请确认对方是当前组织的成员，并已登录 Orbit。");
    }
    this.operations.mutate({ type: "agent-space", id }, role === null ? "space.member.remove" : "space.member.set",
      () => writeSpaceMember(this.storage.database, issuer, id, subject, role), "space.manage");
    return { subject, role };
  }

  private requireVisible(id: string) {
    // Each organization has at most 20 spaces. Use the same visibility rule for discovery and direct access.
    const space = this.list().find(space => space.id === id);
    if (!space) throw new AgentSpaceError(404, "SPACE_NOT_FOUND", "空间不存在。");
    return space;
  }
}
