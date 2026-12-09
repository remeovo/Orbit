import { expect, it } from "vitest";
import type { AgentBuilderSession } from "@orbit/runtime-contracts";
import { builderHistoryPage, builderSessionPage, builderSessionView } from "../../../src/agent-builder/builder-session-history.js";
const session: AgentBuilderSession = { id: "s1", title: "翻译", revision: 0, modelId: "qa", agentId: "a1", plan: { name: "翻译", description: "", systemPrompt: "翻译", preferences: "", modelId: "qa", skillIds: [] }, operations: [], createdAt: 1, updatedAt: 1, messages: Array.from({ length: 80 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? "assistant" : "user", content: `原文${i}`, at: i })) };
it("历史分页覆盖完整原文无缺口，拒绝半轮或其他会话游标", () => {
  const recent = builderHistoryPage(session, { limit: 10 }); expect(recent.messages).toHaveLength(20);
  expect(recent.nextBeforeId).toBe("m60");
  const older = builderHistoryPage(session, { beforeId: recent.nextBeforeId, limit: 50 });
  expect([...older.messages, ...recent.messages]).toEqual(session.messages);
  expect(() => builderHistoryPage(session, { beforeId: "m61" })).toThrow();
  expect(() => builderHistoryPage(session, { beforeId: "foreign" })).toThrow();
  expect(() => builderHistoryPage(session, { limit: 100 })).toThrow();
  expect(builderSessionView(session).historyWindow.totalMessages).toBe(80); expect(session.messages).toHaveLength(80);
});
it("列表分页稳定且绑定筛选；归档、删除和消息正文不混入活跃列表", () => {
  const sessions = Array.from({ length: 5 }, (_, i) => ({ ...session, id: `s${i}`, updatedAt: i }));
  sessions.push({ ...session, id: "archived", lifecycle: "archived" }, { ...session, id: "deleted", lifecycle: "deleted" });
  const first = builderSessionPage(sessions, { limit: 2 });
  const second = builderSessionPage(sessions, { limit: 2, cursor: first.nextCursor });
  const third = builderSessionPage(sessions, { limit: 2, cursor: second.nextCursor });
  expect([...first.items, ...second.items, ...third.items].map(item => item.id)).toEqual(["s4", "s3", "s2", "s1", "s0"]);
  expect(JSON.stringify(first)).not.toContain("原文"); expect(third.nextCursor).toBeUndefined();
  expect(() => builderSessionPage(sessions, { lifecycle: "deleted", cursor: first.nextCursor })).toThrow();
  expect(builderSessionPage(sessions, { lifecycle: "archived" }).items.map(item => item.id)).toEqual(["archived"]);
});
