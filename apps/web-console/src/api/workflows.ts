import { browserOrganizationContext, type BrowserWorkflowRunPage } from "@orbit/runtime-contracts";
import type { OrganizationRequestScope } from "./client";
import { createAppError } from "../lib/errors/error-factory";
import {
  isTerminalWorkflowRunStatus,
  isWorkflowDraft,
  isWorkflowVersion,
  normalizeWorkflowDraft,
  type WorkflowDraft,
  type WorkflowDraftValidation,
  type WorkflowRunSnapshot,
  type WorkflowRuntimeEvent,
  type WorkflowVersion,
} from "@orbit/workflow-core";
import {
  type WorkflowVersionSummary,
  type WorkflowImportPreview,
  type StartWorkflowRunInput,
  type WorkflowRunEventStream,
} from "./types";
import {
  type EventSourceConstructor,
  asObject,
  asString,
  requestJson,
  jsonRequest,
  parseEventData,
} from "./client";

function workflowDraft(value: unknown): WorkflowDraft {
  if (!isWorkflowDraft(value))
    throw createAppError(value, { code: "INVALID_RESPONSE" });
  return normalizeWorkflowDraft(value);
}

/** 读取服务端权威 Workflow 草稿列表。 */
export async function fetchWorkflowDrafts(scope?: OrganizationRequestScope): Promise<WorkflowDraft[]> {
  const response = await requestJson<{ data?: unknown }>("/api/workflows", undefined, scope);
  return Array.isArray(response.data) ? response.data.map(workflowDraft) : [];
}

/** 批量读取服务端发布前校验，结果与草稿 revision 绑定。 */
export async function fetchWorkflowValidations(): Promise<WorkflowDraftValidation[]> {
  const response = await requestJson<{ data: WorkflowDraftValidation[] }>("/api/workflows/validations");
  if (!Array.isArray(response.data)) throw createAppError(response, { code: "INVALID_RESPONSE" });
  return response.data;
}

/** 读取一份服务端 Workflow 草稿。 */
export async function fetchWorkflowDraft(id: string, signal?: AbortSignal): Promise<WorkflowDraft> {
  const response = await requestJson<{ data?: unknown }>(
    `/api/workflows/${encodeURIComponent(id)}`, { signal },
  );
  return workflowDraft(response.data);
}

/** 在服务端创建 Workflow 草稿。 */
export async function createWorkflowDraftRemote(
  draft: WorkflowDraft,
  scope?: OrganizationRequestScope,
): Promise<WorkflowDraft> {
  const response = await requestJson<{ data?: unknown }>(
    "/api/workflows",
    jsonRequest("POST", { draft }),
    scope,
  );
  return workflowDraft(response.data);
}

/** 使用 expectedRevision 显式保存 Workflow 草稿。 */
export async function saveWorkflowDraftRemote(
  id: string,
  expectedRevision: number,
  draft: WorkflowDraft,
  scope?: OrganizationRequestScope,
): Promise<WorkflowDraft> {
  const response = await requestJson<{ data?: unknown }>(
    `/api/workflows/${encodeURIComponent(id)}`,
    jsonRequest("PUT", { expectedRevision, draft }),
    scope,
  );
  return workflowDraft(response.data);
}

/** 使用 expectedRevision 自动保存 Workflow 草稿。 */
export async function autoSaveWorkflowDraft(
  id: string,
  expectedRevision: number,
  draft: WorkflowDraft,
): Promise<WorkflowDraft> {
  const response = await requestJson<{ data?: unknown }>(
    `/api/workflows/${encodeURIComponent(id)}/autosave`,
    jsonRequest("POST", { expectedRevision, draft }),
  );
  return workflowDraft(response.data);
}

/** 删除指定 revision 的服务端 Workflow 草稿。 */
export async function deleteWorkflowDraftRemote(
  id: string,
  revision: number,
): Promise<void> {
  await requestJson(
    `/api/workflows/${encodeURIComponent(id)}?revision=${revision}`,
    { method: "DELETE" },
  );
}

/** 发布当前 revision 为不可变版本。 */
export async function publishWorkflowDraft(
  id: string,
  expectedRevision: number,
  releaseNotes = "",
  scope?: OrganizationRequestScope,
): Promise<WorkflowVersion> {
  const response = await requestJson<{ data: WorkflowVersion }>(
    `/api/workflows/${encodeURIComponent(id)}/publish`,
    jsonRequest("POST", { expectedRevision, releaseNotes }),
    scope,
  );
  return response.data;
}

/** 读取 Workflow 不可变版本摘要。 */
export async function fetchWorkflowVersions(
  id: string,
  scope?: OrganizationRequestScope,
): Promise<WorkflowVersionSummary[]> {
  const response = await requestJson<{ data?: WorkflowVersionSummary[] }>(
    `/api/workflows/${encodeURIComponent(id)}/versions`,
    undefined, scope,
  );
  return Array.isArray(response.data) ? response.data : [];
}

/** 读取所选发布版本的完整定义，供运行输入和只读预览使用。 */
export async function fetchWorkflowVersion(id: string, versionId: string, scope?: OrganizationRequestScope, signal?: AbortSignal): Promise<WorkflowVersion> {
  const response = await requestJson<{ data?: unknown }>(
    `/api/workflows/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}`, { signal }, scope,
  );
  if (!isWorkflowVersion(response.data)) throw createAppError(response.data, { code: "INVALID_RESPONSE" });
  return response.data;
}

/** 从历史版本创建一份独立草稿。 */
export async function createDraftFromWorkflowVersion(
  id: string,
  versionId: string,
): Promise<WorkflowDraft> {
  const response = await requestJson<{ data?: unknown }>(
    `/api/workflows/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/drafts`,
    { method: "POST" },
  );
  return workflowDraft(response.data);
}

/** 预检 workflow v2 或旧 v1 导入数据。 */
export async function previewWorkflowImport(
  draft: unknown,
): Promise<WorkflowImportPreview> {
  const response = await requestJson<{ data: WorkflowImportPreview }>(
    "/api/workflows/import/preview",
    jsonRequest("POST", { draft }),
  );
  return { ...response.data, draft: workflowDraft(response.data.draft) };
}

/** 将 workflow v2 或旧 v1 数据导入服务端。 */
export async function importWorkflowDraft(draft: unknown): Promise<WorkflowDraft> {
  const response = await requestJson<{ data?: unknown }>(
    "/api/workflows/import",
    jsonRequest("POST", { draft }),
  );
  return workflowDraft(response.data);
}

/** 从服务端权威数据源导出 workflow v2 草稿。 */
export async function exportWorkflowDraft(id: string): Promise<WorkflowDraft> {
  const response = await requestJson<{ data?: unknown }>(
    `/api/workflows/${encodeURIComponent(id)}/export`,
  );
  return workflowDraft(response.data);
}

/** 校验 BFF 返回的运行快照基本结构。 */
export function workflowRun(value: unknown): WorkflowRunSnapshot {
  const run = asObject(value);
  if (
    !asString(run.id) ||
    !asString(run.workflowId) ||
    !asString(run.mode) ||
    !asString(run.status)
  ) {
    throw createAppError(value, { code: "INVALID_RESPONSE" });
  }
  return run as WorkflowRunSnapshot;
}

/** 启动单节点、草稿或发布版本运行。 */
export async function startWorkflowRun(
  input: StartWorkflowRunInput,
  scope?: OrganizationRequestScope,
): Promise<WorkflowRunSnapshot> {
  const response = await requestJson<{ data?: unknown }>(
    "/api/workflow-runs",
    jsonRequest("POST", input),
    scope,
  );
  return workflowRun(response.data);
}

/** 读取指定工作流的近期运行索引。 */
export async function fetchWorkflowRuns(workflowId: string): Promise<WorkflowRunSnapshot[]> {
  const response = await requestJson<{ data?: unknown[] }>(`/api/workflow-runs?workflowId=${encodeURIComponent(workflowId)}`);
  return (response.data ?? []).map(workflowRun);
}

/** 读取一个 Workflow 的运行摘要，活动运行优先。 */
export async function fetchWorkflowRunPage(
  workflowId: string,
  { cursor, signal }: { cursor?: string; signal?: AbortSignal } = {},
  scope?: OrganizationRequestScope,
): Promise<BrowserWorkflowRunPage> {
  const query = new URLSearchParams({ workflowId, limit: "10" });
  if (cursor) query.set("cursor", cursor);
  const response = await requestJson<{ data: BrowserWorkflowRunPage }>(`/api/workflow-runs?${query}`, { signal }, scope);
  return response.data;
}

/** 查询运行最新快照。 */
export async function fetchWorkflowRun(
  runId: string,
  signal?: AbortSignal,
): Promise<WorkflowRunSnapshot> {
  const response = await requestJson<{ data?: unknown }>(
    `/api/workflow-runs/${encodeURIComponent(runId)}`,
    signal ? { signal } : undefined,
  );
  return workflowRun(response.data);
}

/** 读取启动时固定的流程定义；null 表示旧记录没有可恢复的快照。 */
export async function fetchWorkflowRunDefinition(runId: string, signal?: AbortSignal): Promise<WorkflowDraft | null> {
  const response = await requestJson<{ data: unknown }>(`/api/workflow-runs/${encodeURIComponent(runId)}/definition`, { signal });
  return response.data === null ? null : workflowDraft(response.data);
}

/** 取消运行并返回 Agent 当前快照。 */
export async function cancelWorkflowRun(
  runId: string,
  scope?: OrganizationRequestScope,
): Promise<WorkflowRunSnapshot> {
  const response = await requestJson<{ data?: unknown }>(
    `/api/workflow-runs/${encodeURIComponent(runId)}/cancel`,
    jsonRequest("POST", {}),
    scope,
  );
  return workflowRun(response.data);
}

/** 向具体 Workflow run 提交当前 waiting interrupt 的决定。 */
export async function resumeWorkflowRun(
  runId: string,
  input: {
    interruptId: string;
    action: "approve" | "reject";
    data: Record<string, unknown>;
    idempotencyKey: string;
  },
  scope?: OrganizationRequestScope,
): Promise<WorkflowRunSnapshot> {
  const response = await requestJson<{ data?: unknown }>(
    `/api/workflow-runs/${encodeURIComponent(runId)}/resume`,
    jsonRequest("POST", input),
    scope,
  );
  return workflowRun(response.data);
}

/** 确认从当前故障检查点继续执行原运行。 */
export async function recoverWorkflowRun(runId: string, recoveryId: string): Promise<WorkflowRunSnapshot> {
  const response = await requestJson<{ data?: unknown }>(
    `/api/workflow-runs/${encodeURIComponent(runId)}/recover`,
    jsonRequest("POST", { recoveryId }),
  );
  return workflowRun(response.data);
}

const workflowEventTypes = [
  "run.status",
  "node.status",
  "node.log",
  "node.output",
  "node.input",
  "run.output",
  "run.waiting",
];

/** 建立可自动重连的 EventSource，并在客户端按 event id 去重。 */
export function createWorkflowRunEventStream(input: {
  runId: string;
  sinceId?: number;
  scope?: OrganizationRequestScope;
  onEvent: (event: WorkflowRuntimeEvent) => void;
  onError?: () => void;
  onTerminal?: (
    event: Extract<WorkflowRuntimeEvent, { type: "run.status" }>,
  ) => void;
  eventSourceCtor?: EventSourceConstructor;
}): WorkflowRunEventStream {
  const EventSourceImpl = input.eventSourceCtor ?? globalThis.EventSource;
  if (!EventSourceImpl) throw createAppError("EventSource unavailable", { code: "BROWSER_UNSUPPORTED" });
  const delivered = new Set<number>();
  const source = new EventSourceImpl(
    `/api/workflow-runs/${encodeURIComponent(input.runId)}/events?since_id=${input.sinceId ?? 0}${input.scope ? `&organizationContext=${encodeURIComponent(browserOrganizationContext(input.scope))}` : ""}`,
  );
  source.onerror = () => input.onError?.();
  for (const type of workflowEventTypes) {
    source.addEventListener(type, (rawEvent) => {
      const message = rawEvent as MessageEvent<string>;
      const event = parseEventData(message.data) as WorkflowRuntimeEvent;
      if (!event || typeof event.id !== "number" || delivered.has(event.id))
        return;
      delivered.add(event.id);
      input.onEvent(event);
      if (
        event.type === "run.status" &&
        isTerminalWorkflowRunStatus(event.status)
      ) {
        source.close();
        input.onTerminal?.(event);
      }
    });
  }
  return { close: () => source.close() };
}
