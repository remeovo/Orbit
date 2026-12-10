import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { AgentSpace } from "@orbit/runtime-contracts";
import { AgentSpaceError } from "./agent-space-access.js";
import { spaceText } from "./agent-space-input.js";

// Verified SaaS issuers cannot be empty. The local workbench has one account scope.
export const localWorkspaceScope = ["", "local"] as const;

/** Checks workspace membership in the server's local account scope. */
export function hasLocalWorkspace(database: Database.Database, workspaceId: string) {
  return Boolean(database.prepare("select 1 from agent_spaces where issuer=? and owner=? and id=?").get(...localWorkspaceScope, workspaceId));
}

/** Creates one workspace in an identity scope already resolved by the server. */
export function createAgentSpace(database: Database.Database, issuer: string, subject: string, input: Record<string, unknown>): AgentSpace {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => key !== "name")) {
    throw new AgentSpaceError(400, "SPACE_INPUT_INVALID", "创建工作区只接受名称。");
  }
  const name = spaceText(input.name, 80);
  return database.transaction(() => {
    const count = database.prepare("select count(*) from agent_spaces where issuer=? and owner=?").pluck().get(issuer, subject) as number;
    if (count >= 20) throw new AgentSpaceError(429, "SPACE_COUNT_LIMIT", "个人空间已达 20 个。");
    const id = randomUUID();
    database.prepare("insert into agent_spaces values (?,?,?,?)").run(issuer, id, subject, name);
    return { id, name, role: "owner" as const };
  }).immediate();
}
