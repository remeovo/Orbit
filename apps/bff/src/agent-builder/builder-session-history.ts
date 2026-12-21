import type { AgentBuilderSession, BuilderHistoryPage, BuilderSessionLifecycle, BuilderSessionPage } from "@orbit/runtime-contracts";
/** 限制用户请求分页大小，完整原文仅留在产品存储中。 */
export function builderPageLimit(value: unknown, fallback = 20) {
  if (value === undefined || value === "") return fallback;
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new Error("分页大小必须为 1–50。");
  return limit;
}
/** 旧会话默认活跃；历史包含原始完整回合，不会半轮截断。 */
export function builderHistoryPage(session: AgentBuilderSession, query: { beforeId?: string; limit?: unknown } = {}): BuilderHistoryPage {
  const size = builderPageLimit(query.limit) * 2;
  const end = query.beforeId ? session.messages.findIndex(message => message.id === query.beforeId) : session.messages.length;
  if (end < 0 || end % 2 !== 0) throw new Error("历史游标已失效或不属于当前会话。");
  const start = Math.max(0, end - size);
  return { messages: session.messages.slice(start, end), totalMessages: session.messages.length, ...(start ? { nextBeforeId: session.messages[start]!.id } : {}) };
}
/** 响应只传近期正文和审计窗口；模型仍由服务端读取完整原文。 */
export function builderSessionView(session: AgentBuilderSession) {
  const { messages, totalMessages, nextBeforeId } = builderHistoryPage(session, { limit: 10 });
  return { ...session, messages, turns: session.turns?.slice(-10), planChanges: session.planChanges?.slice(-20), profileChanges: session.profileChanges?.slice(-10), historyWindow: { totalMessages, ...(nextBeforeId ? { nextBeforeId } : {}) } };
}
/** 更新时间与 ID 组成稳定排序键，游标绑定筛选范围。 */
export function builderSessionPage(sessions: AgentBuilderSession[], query: { lifecycle?: string; search?: string; cursor?: string; limit?: unknown; agentId?: string; mode?: string } = {}): BuilderSessionPage {
  const lifecycle = query.lifecycle ?? "active";
  if (!["active", "archived", "deleted"].includes(lifecycle)) throw new Error("会话筛选无效。");
  if (query.mode && !["agent", "workflow"].includes(query.mode)) throw new Error("设计类型无效。");
  const search = query.search?.trim().toLocaleLowerCase() ?? "";
  if (search.length > 100) throw new Error("搜索内容过长。");
  const scope = JSON.stringify([lifecycle, search, query.agentId ?? "", query.mode ?? ""]);
  let anchor: { id: string; updatedAt: number; scope: string } | undefined;
  if (query.cursor) {
    if (query.cursor.length > 1000) throw new Error("会话游标无效。");
    try { anchor = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8")); } catch { throw new Error("会话游标无效。"); }
    if (!anchor || typeof anchor.id !== "string" || !Number.isSafeInteger(anchor.updatedAt) || anchor.scope !== scope) throw new Error("会话游标与当前筛选不一致。");
  }
  const limit = builderPageLimit(query.limit);
  const ordered = sessions.filter(session => [undefined, "agent", "workflow"].includes(session.mode) && (session.lifecycle ?? "active") === lifecycle && (!query.agentId || session.agentId === query.agentId) && (!query.mode || (session.mode ?? "agent") === query.mode) && (!search || session.title.toLocaleLowerCase().includes(search)))
    .sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
  const remaining = ordered.filter(session => !anchor || session.updatedAt < anchor.updatedAt || (session.updatedAt === anchor.updatedAt && session.id.localeCompare(anchor.id) < 0));
  const selected = remaining.slice(0, limit), last = selected.at(-1);
  return { items: selected.map(({ id, title, revision, updatedAt, agentId, agentRevision, lifecycle, mode }) => ({ id, title, revision, updatedAt, agentId, agentRevision, mode, lifecycle: lifecycle ?? "active" as BuilderSessionLifecycle })),
    ...(remaining.length > limit && last ? { nextCursor: Buffer.from(JSON.stringify({ id: last.id, updatedAt: last.updatedAt, scope })).toString("base64url") } : {}) };
}
