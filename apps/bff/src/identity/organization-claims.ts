import { createHash } from "node:crypto";
import { PERSONAL_TENANT_PREFIX } from "@orbit/service-auth";
import type { TenantContext } from "./tenant-context.js";
import { organizationRolesFromClaim, type OrganizationRole } from "./organization-roles.js";

/** 已验签身份中的组织列表和选择；仅服务端 session 可以保存该对象。 */
export interface VerifiedIdentity extends Pick<TenantContext, "issuer" | "subject"> {
  readonly organizations: ReadonlyArray<{ readonly id: string; readonly alias: string; readonly roles?: readonly OrganizationRole[] }>;
  readonly selectedTenantId: string;
  readonly selectedAt: number;
  readonly personalTenantId?: string;
}

/** 个人归属由已验签的 issuer 和 subject 派生，保留前缀与组织 ID 隔离。 */
export function personalTenantId(issuer: string, subject: string): string {
  return PERSONAL_TENANT_PREFIX + createHash("sha256").update(JSON.stringify([issuer, subject])).digest("hex");
}

/** 个人入口启用时允许没有组织；签名中出现的组织仍需完整校验。 */
export function verifiedIdentityFromClaims(claims: Record<string, unknown>, personalEnabled = false): VerifiedIdentity {
  const organization = claims.organization === undefined && personalEnabled ? {} : claims.organization;
  if (typeof claims.iss !== "string" || !claims.iss || typeof claims.sub !== "string" || !claims.sub ||
    !organization || typeof organization !== "object" || Array.isArray(organization)) {
    throw new Error("Verified OIDC identity requires organization IDs");
  }
  const organizations: Array<{ id: string; alias: string }> = [];
  const seen = new Set<string>();
  if (Object.keys(organization).length > 100) throw new Error("OIDC organization mapping is invalid");
  for (const [alias, value] of Object.entries(organization)) {
    if (!alias || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("OIDC organization mapping is invalid");
    const id = (value as Record<string, unknown>).id;
    if (typeof id !== "string" || !id.trim() || id.length > 200 || id.startsWith(PERSONAL_TENANT_PREFIX) || seen.has(id)) throw new Error("OIDC organization ID is invalid");
    organizations.push({ id, alias });
    seen.add(id);
  }
  const personal = personalEnabled ? personalTenantId(claims.iss, claims.sub) : undefined;
  const selectedTenantId = organizations[0]?.id ?? personal;
  if (!selectedTenantId) throw new Error("Verified OIDC identity requires organization IDs");
  const roles = organizationRolesFromClaim(claims.orbit_org_roles, seen);
  return Object.freeze({
    issuer: claims.iss, subject: claims.sub,
    organizations: Object.freeze(organizations.map((organization) => Object.freeze({ ...organization, roles: roles.get(organization.id) ?? Object.freeze([]) }))),
    selectedTenantId, selectedAt: Date.now(), ...(personal ? { personalTenantId: personal } : {}),
  });
}
