import { readAgentBuilderEvents, type AgentBuilderCatalog, type AgentBuilderEvent, type AgentBuilderPlan, type AgentBuilderSession } from "@orbit/runtime-contracts";
import { fetchResponse, jsonRequest, requestJson, readJsonResponse } from "./client";
export type { AgentBuilderCatalog, AgentBuilderEvent, AgentBuilderPlan, AgentBuilderSession };
export type BuilderSessionSummary = Pick<AgentBuilderSession, "id" | "title" | "revision" | "updatedAt" | "agentId" | "agentRevision">;
const root = "/api/agent-builder";
/** 搭建会话的目录、历史与方案接口。 */
export const agentBuilderApi = {
  catalog: async () => (await requestJson<{ data: AgentBuilderCatalog }>(`${root}/catalog`)).data,
  list: async () => (await requestJson<{ data: BuilderSessionSummary[] }>(`${root}/sessions`)).data,
  get: async (id: string) => (await requestJson<{ data: AgentBuilderSession }>(`${root}/sessions/${encodeURIComponent(id)}`)).data,
  create: async (modelId: string, agentId?: string) => (await requestJson<{ data: AgentBuilderSession }>(`${root}/sessions`, jsonRequest("POST", { modelId, agentId }))).data,
  plan: async (session: AgentBuilderSession, plan: AgentBuilderPlan) => (await requestJson<{ data: AgentBuilderSession }>(`${root}/sessions/${session.id}/plan`, jsonRequest("PATCH", { revision: session.revision, plan }))).data,
  apply: async (session: AgentBuilderSession) => (await requestJson<{ data: AgentBuilderSession }>(`${root}/sessions/${session.id}/apply`, jsonRequest("POST", { revision: session.revision }))).data,
  async turn(session: AgentBuilderSession, modelId: string, message: string, turnId: string, signal: AbortSignal, onEvent: (event: AgentBuilderEvent) => void) {
    const response = await fetchResponse(`${root}/sessions/${session.id}/messages`, { ...jsonRequest("POST", { revision: session.revision, modelId, message, turnId }), signal });
    if (!response.ok) await readJsonResponse(response);
    if (!response.body) throw new Error("empty builder response");
    let complete = false;
    for await (const event of readAgentBuilderEvents(response.body)) {
      onEvent(event);
      if (event.type === "session") complete = true;
      if (event.type === "error") return;
    }
    if (!complete) throw new Error("incomplete builder response");
  },
};
