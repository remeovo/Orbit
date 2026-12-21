import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { AgentSpace, AgentSpaceMember } from "@orbit/runtime-contracts";
import { AgentSpaceError } from "./agent-space-access.js";
import { spaceText } from "./agent-space-input.js";

// Verified SaaS issuers cannot be empty. The local workbench has one account scope.
export const localWorkspaceScope = ["", "local"] as const;

/** Checks workspace membership in the server's local account scope. */
export function hasLocalWorkspace(database: Database.Database, workspaceId: string) {
  return Boolean(database.prepare("select 1 from agent_spaces where issuer=? and owner=? and id=? and organization_id is null")
    .get(...localWorkspaceScope, workspaceId));
}

/** Creates one workspace in an identity scope already resolved by the server. */
export function createAgentSpace(database: Database.Database, issuer: string, subject: string, input: Record<string, unknown>, organization?: { id: string; spaceId: string }): AgentSpace {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => key !== "name")) {
    throw new AgentSpaceError(400, "SPACE_INPUT_INVALID", "创建工作区只接受名称。");
  }
  const name = spaceText(input.name, 80);
  return database.transaction(() => {
    const count = (organization
      ? database.prepare("select count(*) from agent_spaces where issuer=? and organization_id=?").pluck().get(issuer, organization.id)
      : database.prepare("select count(*) from agent_spaces where issuer=? and owner=? and organization_id is null").pluck().get(issuer, subject)) as number;
    if (count >= 20) throw new AgentSpaceError(429, "SPACE_COUNT_LIMIT", organization ? "组织空间已达 20 个。" : "个人空间已达 20 个。");
    const id = organization?.spaceId ?? randomUUID();
    database.prepare("insert into agent_spaces(issuer,id,owner,name,organization_id) values (?,?,?,?,?)")
      .run(issuer, id, subject, name, organization?.id ?? null);
    return { id, name, role: "owner" as const };
  }).immediate();
}

/** Caller has already authorized management of the space. */
export function listSpaceMembers(database: Database.Database, issuer: string, id: string) {
  return database.prepare("select subject,role from agent_space_members where issuer=? and space_id=? order by subject")
    .all(issuer, id) as AgentSpaceMember[];
}

/** Updates an authorized space's membership within its caller's write transaction. */
export function writeSpaceMember(database: Database.Database, issuer: string, id: string, subject: string, role: AgentSpaceMember["role"] | null) {
  if (role === null) {
    database.prepare("delete from agent_space_members where issuer=? and space_id=? and subject=?").run(issuer, id, subject);
    return;
  }
  const count = database.prepare("select count(*) from agent_space_members where issuer=? and space_id=? and subject<>?")
    .pluck().get(issuer, id, subject) as number;
  if (count >= 20) throw new AgentSpaceError(429, "SPACE_MEMBER_LIMIT", "空间成员已达 20 人。");
  database.prepare("insert into agent_space_members values (?,?,?,?) on conflict (issuer,space_id,subject) do update set role=excluded.role")
    .run(issuer, id, subject, role);
}
