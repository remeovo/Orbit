import { Inject, Injectable } from "@nestjs/common";
import type { AgentSpace, AgentSpaceNavigation } from "@orbit/runtime-contracts";
import { AgentProxyService, getObject } from "../runtime-connection/agent-proxy.service.js";
import { SopDatabase } from "../storage/sop-database.js";
import { AgentSpaceError } from "./agent-space-access.js";
import { createAgentSpace } from "./agent-space-catalog.js";
import { spaceText } from "./agent-space-input.js";

// Verified SaaS issuers cannot be empty. The local workbench has one account scope.
const localScope = ["", "local"] as const;

/** Links existing local Orbit sessions to workspaces without storing their messages. */
@Injectable()
export class LocalSpaceConversations {
  constructor(@Inject(SopDatabase) private readonly storage: SopDatabase,
    @Inject(AgentProxyService) private readonly runtime: AgentProxyService) {}

  list(): AgentSpaceNavigation {
    const db = this.storage.database;
    return {
      spaces: db.prepare("select id,name,'owner' as role from agent_spaces where issuer=? and owner=? order by name,id")
        .all(...localScope) as AgentSpace[],
      conversations: db.prepare("select session_id as sessionId,space_id as workspaceId from agent_space_conversations where issuer=? and subject=?")
        .all(...localScope) as AgentSpaceNavigation["conversations"],
    };
  }

  createSpace(input: Record<string, unknown>) {
    return createAgentSpace(this.storage.database, ...localScope, input);
  }

  async createConversation(value: unknown) {
    const workspaceId = this.workspace(value);
    const result = await this.runtime.createSession();
    const body = getObject(result.body);
    if (!result.ok || body.ok === false) return result;
    const sessionId = getObject(body.session).id;
    if (typeof sessionId !== "string" || !sessionId) throw new AgentSpaceError(502, "SPACE_CONVERSATION_UNAVAILABLE", "未能取得新会话 ID。");
    this.assign(sessionId, workspaceId);
    return result;
  }

  async moveConversation(id: string, value: unknown) {
    const workspaceId = value === null ? null : this.workspace(value);
    const sessionId = this.conversationId(id);
    const result = await this.runtime.sessionDetail(sessionId);
    if (result.status === 404) throw new AgentSpaceError(404, "SPACE_CONVERSATION_NOT_FOUND", "会话不存在。");
    const body = getObject(result.body);
    const session = getObject(body.session);
    if (!result.ok || body.ok === false || session.id !== sessionId) {
      throw new AgentSpaceError(502, "SPACE_CONVERSATION_UNAVAILABLE", "无法确认会话，请稍后重试。");
    }
    if (session.busy === true) throw new AgentSpaceError(409, "SPACE_CONVERSATION_BUSY", "会话正在运行，请在完成后移入工作区。");
    if (workspaceId) this.assign(sessionId, workspaceId);
    else this.forget(sessionId);
    return { sessionId, workspaceId };
  }

  async deleteConversation(id: string) {
    const sessionId = this.conversationId(id);
    const result = await this.runtime.proxyJson({ method: "DELETE", pathname: `/sessions/${encodeURIComponent(sessionId)}` });
    if (result.ok && result.status === 200 && getObject(result.body).ok === true) this.forget(sessionId);
    return result;
  }

  private conversationId(value: unknown) {
    const id = spaceText(value, 128);
    if (id === "." || id === ".." || /[/\\]/.test(id)) {
      throw new AgentSpaceError(400, "SPACE_INPUT_INVALID", "对话 ID 无效。");
    }
    return id;
  }

  private forget(sessionId: string) {
    this.storage.database.prepare("delete from agent_space_conversations where issuer=? and subject=? and session_id=?")
      .run(...localScope, sessionId);
  }

  private workspace(value: unknown) {
    const workspaceId = spaceText(value, 64);
    if (!this.storage.database.prepare("select 1 from agent_spaces where issuer=? and owner=? and id=?").get(...localScope, workspaceId)) {
      throw new AgentSpaceError(404, "SPACE_NOT_FOUND", "工作区不存在。");
    }
    return workspaceId;
  }

  private assign(sessionId: string, workspaceId: string) {
    this.storage.database.prepare(`
      insert into agent_space_conversations(issuer,subject,session_id,space_id) values (?,?,?,?)
      on conflict(issuer,subject,session_id) do update set space_id=excluded.space_id
    `).run(...localScope, sessionId, workspaceId);
  }
}
