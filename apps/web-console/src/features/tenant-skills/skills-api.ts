import type { BrowserIdentitySession, OrganizationSkillDetails, OrganizationSkillDirectoryFilters, OrganizationSkillVersion, OrganizationSkillReferences, OrganizationSkillTransition, OrganizationTextSkillPackage } from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "../../api/client";

/** 组织技能控制面；所有读写附带预期组织，并可在离开页面时中止。 */
export function skillApi(session: BrowserIdentitySession, signal: AbortSignal) {
  const call = async <T>(suffix: string, init?: RequestInit) => (await requestJson<{ data: T }>(`/api/organization-skills${suffix}`, { ...init, signal }, session)).data;
  const path = (reference: string) => `/${encodeURIComponent(reference)}`;
  return {
    list: (scope: "organization" | "public", cursor = "", { query, skillId, status }: OrganizationSkillDirectoryFilters = {}) => {
      const params = new URLSearchParams({ scope, limit: "100", cursor });
      if (query) params.set("query", query);
      if (skillId) params.set("skillId", skillId);
      if (status) params.set("status", status);
      return call<{ items: OrganizationSkillVersion[]; nextCursor?: string }>(`?${params}`);
    },
    get: (reference: string) => call<OrganizationSkillDetails>(path(reference)),
    content: (reference: string) => call<OrganizationTextSkillPackage>(`${path(reference)}/package`),
    references: (reference: string) => call<OrganizationSkillReferences>(`${path(reference)}/references`),
    upload: (value: OrganizationTextSkillPackage) => call<OrganizationSkillVersion>("", jsonRequest("POST", value)),
    publish: (value: OrganizationSkillVersion) => call<OrganizationSkillVersion>(`${path(value.reference)}/publish`, jsonRequest("POST", { packageSha256: value.packageSha256 })),
    transition: (value: OrganizationSkillVersion, action: OrganizationSkillTransition) => call<OrganizationSkillVersion>(`${path(value.reference)}/lifecycle/${action}`, jsonRequest("POST", { expectedRevision: value.revision })),
  };
}
