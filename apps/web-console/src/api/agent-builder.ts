import type { BuilderWorkflowDesign } from "@orbit/runtime-contracts";
import type { BuilderSessionPage, BuilderHistoryPage, BuilderSessionLifecycle } from "@orbit/runtime-contracts";
import { readAgentBuilderEvents, type BuilderProfile, type AgentBuilderCatalog, type AgentBuilderEvent, type AgentBuilderPlan, type AgentBuilderSession, type AgentBuilderTurn } from "@orbit/runtime-contracts";
import { fetchResponse, jsonRequest, requestJson, readJsonResponse } from "./client";
export type { AgentBuilderCatalog, AgentBuilderEvent, AgentBuilderPlan, AgentBuilderSession };
export type BuilderSessionSummary = Pick<AgentBuilderSession, "id" | "title" | "revision" | "updatedAt" | "agentId" | "agentRevision">;
const root = "/api/agent-builder";
/** 搭建会话的目录、历史与方案接口。 */
export const agentBuilderApi = {
  profile: async () => (await requestJson<{ data: BuilderProfile }>(`${root}/profile`)).data,
  adoptProfile: async (session: AgentBuilderSession, fingerprint: string) => (await requestJson<{ data: AgentBuilderSession }>(`${root}/sessions/${session.id}/profile`, jsonRequest("POST", { revision: session.revision, fingerprint }))).data,
  catalog: async () => (await requestJson<{ data: AgentBuilderCatalog }>(`${root}/catalog`)).data,
  page: async (query: { lifecycle?: BuilderSessionLifecycle; search?: string; cursor?: string; agentId?: string; mode?: "agent" | "workflow" } = {}) => (await requestJson<{ data: BuilderSessionPage }>(`${root}/session-pages?${new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined))}`)).data,
  history: async (id: string, beforeId: string) => (await requestJson<{ data: BuilderHistoryPage }>(`${root}/sessions/${encodeURIComponent(id)}/history?${new URLSearchParams({ beforeId, limit: "10" })}`)).data,
  lifecycle: async (id: string, revision: number, lifecycle: BuilderSessionLifecycle) => (await requestJson<{ data: AgentBuilderSession }>(`${root}/sessions/${encodeURIComponent(id)}/lifecycle`, jsonRequest("PATCH", { revision, lifecycle }))).data,
  list: async () => (await requestJson<{ data: BuilderSessionSummary[] }>(`${root}/sessions`)).data,
  get: async (id: string) => (await requestJson<{ data: AgentBuilderSession }>(`${root}/sessions/${encodeURIComponent(id)}`)).data,
  create: async (modelId: string, agentId?: string, mode?: "agent" | "workflow") => (await requestJson<{ data: AgentBuilderSession }>(`${root}/sessions`, jsonRequest("POST", { modelId, agentId, mode }))).data,
  plan: async (session: AgentBuilderSession, plan: AgentBuilderPlan) => (await requestJson<{ data: AgentBuilderSession }>(`${root}/sessions/${session.id}/plan`, jsonRequest("PATCH", { revision: session.revision, plan }))).data,
  undo: async (session: AgentBuilderSession, changeId: string) => (await requestJson<{ data: AgentBuilderSession }>(`${root}/sessions/${session.id}/plan/undo`, jsonRequest("POST", { revision: session.revision, changeId }))).data,
  apply: async (session: AgentBuilderSession) => (await requestJson<{ data: AgentBuilderSession }>(`${root}/sessions/${session.id}/apply`, jsonRequest("POST", { revision: session.revision }))).data,
  workflowUpdate: async (session: AgentBuilderSession, design: BuilderWorkflowDesign) => (await requestJson<{ data: AgentBuilderSession }>(`${root}/sessions/${session.id}/workflow`, jsonRequest("PATCH", { revision: session.revision, design }))).data,
  workflowAction: async (session: AgentBuilderSession, action: string) => (await requestJson<{ data: AgentBuilderSession }>(`${root}/sessions/${session.id}/workflow/${action}`, jsonRequest("POST", { revision: session.revision }))).data,
  workflowStatus: async (id: string) => (await requestJson<{ data: { roles: Array<{ roleId: string; status: string; agentId?: string; versionId?: string; runId?: string; error?: string; output?: Record<string, unknown> }> } }>(`${root}/sessions/${id}/workflow/status`)).data,
  getTurn: async (id: string, turnId: string) => (await requestJson<{ data: AgentBuilderTurn }>(`${root}/sessions/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}`)).data,
  cancel: async (id: string, turnId: string) => (await requestJson<{ data: AgentBuilderTurn }>(`${root}/sessions/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}/cancel`, jsonRequest("POST", {}))).data,
  async turn(session: AgentBuilderSession, modelId: string, message: string, turnId: string, signal: AbortSignal, onEvent: (event: AgentBuilderEvent) => void) {
    const response = await fetchResponse(`${root}/sessions/${session.id}/messages`, { ...jsonRequest("POST", { revision: session.revision, modelId, message, turnId }), signal });
    if (!response.ok) await readJsonResponse(response);
    if (!response.body) throw new Error("empty builder response");
    let complete = false;
    for await (const event of readAgentBuilderEvents(response.body, signal)) {
      if (event.trace && event.trace.turnId !== turnId) throw new Error("搭建响应来自其他回合，请刷新状态。");
      onEvent(event);
      if (event.type === "session") complete = true;
      if (event.type === "error") return;
    }
    if (!complete) throw new Error("incomplete builder response");
  },
};
