import type {
  WorkbenchFile, WorkbenchAttachment, WorkbenchCreateInput, WorkbenchSession, WorkbenchSessionView, WorkbenchSessionPage,
  WorkbenchHistoryPage, WorkbenchEventPage, WorkbenchTurn, WorkbenchMessageInput, WorkbenchTask, AgentBuilderSession, WorkbenchWorkflowImportPreview,
} from "@orbit/runtime-contracts";
import { jsonRequest, requestJson } from "./client";

const root = "/api/workbench";
/** 原件地址限于当前会话。 */
export function workbenchFileUrl(sessionId: string, fileId: string) {
  return `${sessionPath(sessionId)}/files/${encodeURIComponent(fileId)}`;
}
const sessionPath = (id: string) => `${root}/sessions/${encodeURIComponent(id)}`;
/** 主会话专用 API；不复用普通聊天 ID，也不向尚未实现的模型执行入口提交消息。 */
export const workbenchApi = {
  uploadFile: async (id: string, file: File) => (await requestJson<{ data: WorkbenchFile }>(`${sessionPath(id)}/files?${new URLSearchParams({ name: file.name })}`, {
    method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file,
  })).data,
  attachments: async (id: string) => (await requestJson<{ data: WorkbenchAttachment[] }>(`${sessionPath(id)}/attachments`)).data,
  uploadAttachment: async (id: string, name: string, kind: WorkbenchAttachment["kind"], content: unknown) => (await requestJson<{ data: WorkbenchAttachment }>(`${sessionPath(id)}/attachments`, jsonRequest("POST", { name, kind, package: content }))).data,
  workflowAttachmentPreview: async (id: string, attachmentId: string) => (await requestJson<{ data: WorkbenchWorkflowImportPreview }>(`${sessionPath(id)}/attachments/${encodeURIComponent(attachmentId)}/workflow-preview`)).data,
  removeAttachment: async (id: string, attachmentId: string) => (await requestJson<{ data: { removed: boolean } }>(`${sessionPath(id)}/attachments/${encodeURIComponent(attachmentId)}`, jsonRequest("DELETE", {}))).data,
  capabilities: async () => (await requestJson<{ data: { sessions: boolean; execution: boolean } }>(`${root}/capabilities`)).data,
  create: async (input: WorkbenchCreateInput) => (await requestJson<{ data: WorkbenchSessionView }>(`${root}/sessions`, jsonRequest("POST", input))).data,
  list: async (query: { lifecycle?: WorkbenchSession["lifecycle"]; cursor?: string; limit?: number } = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
    return (await requestJson<{ data: WorkbenchSessionPage }>(`${root}/sessions?${params}`)).data;
  },
  get: async (id: string) => (await requestJson<{ data: WorkbenchSessionView }>(sessionPath(id))).data,
  history: async (id: string, before: number) => (await requestJson<{ data: WorkbenchHistoryPage }>(`${sessionPath(id)}/history?${new URLSearchParams({ before: String(before), limit: "10" })}`)).data,
  events: async (id: string, after: number) => (await requestJson<{ data: WorkbenchEventPage }>(`${sessionPath(id)}/events?${new URLSearchParams({ after: String(after), limit: "50" })}`)).data,
  send: async (id: string, input: WorkbenchMessageInput) => (await requestJson<{ data: { turn: WorkbenchTurn; replayed: boolean } }>(`${sessionPath(id)}/messages`, jsonRequest("POST", input))).data,
  turn: async (id: string, turnId: string) => (await requestJson<{ data: WorkbenchTurn }>(`${sessionPath(id)}/turns/${encodeURIComponent(turnId)}`)).data,
  design: async (id: string, taskId: string) => (await requestJson<{ data: { task: WorkbenchTask; session: AgentBuilderSession } }>(`${sessionPath(id)}/tasks/${encodeURIComponent(taskId)}/design`)).data,
  cancel: async (id: string, turnId: string) => (await requestJson<{ data: WorkbenchTurn }>(`${sessionPath(id)}/turns/${encodeURIComponent(turnId)}/cancel`, jsonRequest("POST", {}))).data,
  move: async (session: WorkbenchSession, workspaceId: string | null) =>
    (await requestJson<{ data: WorkbenchSessionView }>(`${sessionPath(session.id)}/workspace`, jsonRequest("PATCH", { revision: session.revision, workspaceId }))).data,
  lifecycle: async (session: WorkbenchSession, lifecycle: WorkbenchSession["lifecycle"]) =>
    (await requestJson<{ data: WorkbenchSession }>(`${sessionPath(session.id)}/lifecycle`, jsonRequest("PATCH", { revision: session.revision, lifecycle }))).data,
};
