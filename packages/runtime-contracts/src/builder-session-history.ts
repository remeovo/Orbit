import type { AgentBuilderSession } from "./agent-builder.js";
/** 搭建历史的生命周期；删除可恢复，不连带删除已有 Agent 或 Workflow。 */
export type BuilderSessionLifecycle = "active" | "archived" | "deleted";
/** 列表只返回摘要，不泄露消息、记忆和完整方案。 */
export type BuilderSessionSummary = Pick<AgentBuilderSession, "id" | "title" | "revision" | "updatedAt" | "agentId" | "agentRevision" | "mode"> & { lifecycle?: BuilderSessionLifecycle };
/** 游标只用于稳定地继续读取当前筛选结果。 */
export type BuilderSessionPage = { items: BuilderSessionSummary[]; nextCursor?: string };
/** 历史从最近完整回合向前读取；服务端保存的原文不裁剪。 */
export type BuilderHistoryPage = { messages: AgentBuilderSession["messages"]; nextBeforeId?: string; totalMessages: number };
/** 会话视图的分页位置，不能替代服务端执行使用的完整会话。 */
export type BuilderHistoryWindow = { totalMessages: number; nextBeforeId?: string };
