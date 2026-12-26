import type { AgentSpaceRunSelection, SpaceWorkflowBinding } from "./agent-spaces.js";
import type { WorkbenchFile } from "./workbench-files.js";
import type { BuilderDesignMemory, BuilderContextSnapshot } from "./agent-builder-memory.js";
import type { BuilderRunProgress } from "./agent-builder-run.js";

/** 主助手关联产品资源的身份，不包含配置正文或凭据；运行详情继续使用原运行契约。 */
export type WorkbenchResource = { type: "agent" | "workflow" | "skill" | "run"; id: string; revision?: number; versionId?: string };
/** 产品协调任务的状态，不替代 Mastra Agent 或 Workflow 的执行状态。 */
export type WorkbenchTaskStatus = "queued" | "running" | "awaiting_user" | "suspended" | "succeeded" | "failed" | "cancelled" | "interrupted";
/** 专业设计上下文保留在设计会话，主任务只记录归属、目标和结果引用。 */
export type WorkbenchTask = {
  id: string; sessionId: string; turnId: string; kind: "agent-design" | "workflow-design";
  goal: string; source?: WorkbenchResource; parentTaskId?: string; roleId?: string; roleDesignHash?: string; status: WorkbenchTaskStatus; abandoned?: boolean; designSessionId?: string; question?: string;
  resources: WorkbenchResource[]; progress?: BuilderRunProgress; createdAt: number; updatedAt: number;
};
/** 显式选择固定 Workflow 版本及属于组织运行的输入。 */
export const SPACE_WORKFLOW_FILE_LIMIT = 2;
export const SPACE_WORKFLOW_FILES_INPUT = "spaceFiles";
export type SpaceWorkflowRunSelection = { versionId: string; inputs?: Record<string, unknown>; fileIds?: string[]; outputName?: string };
/** BFF 在提交启动请求前记录的组织 Workflow 身份。 */
export type SpaceWorkflowRunReference = SpaceWorkflowBinding & { runId: string };

/** 右栏确认生成草稿时，以当前设计任务及用户看到的修订作为写入目标。 */
export type WorkbenchWorkflowDraftSelection = { taskId: string; revision: number };

/** 主回合保留原请求和真实终态，失败记录也可回放；模型预算复用现有共享统计。 */
export type WorkbenchTurn = {
  id: string; sessionId: string; ordinal: number; baseRevision: number; requestFingerprint: string;
  message: string; files?: WorkbenchFile[]; spaceRun?: AgentSpaceRunSelection; workflowRun?: SpaceWorkflowRunReference; saveWorkflowDraft?: WorkbenchWorkflowDraftSelection; replayWorkflowRun?: string; modelId: string; status: "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
  contextSnapshot?: BuilderContextSnapshot;
  startedAt: number; finishedAt?: number; reply?: string; partialReply?: string; error?: { code: string; message: string }; progress?: BuilderRunProgress;
};
/** 临时只读故障的额外尝试次数，沿用同一条操作记录。 */
export const WORKBENCH_TOOL_MAX_RETRIES = 3;

/** 后续产品工具的独立执行记录；成功副作用不因聊天失败而回滚或重发。 */
export type WorkbenchOperation = {
  id: string; sessionId: string; turnId: string; taskId?: string; tool: string; requestFingerprint: string;
  status: "pending" | "running" | "awaiting_confirmation" | "succeeded" | "failed" | "reconciliation_required";
  resources: WorkbenchResource[]; error?: { code: string; message: string };
  retryCount?: number;
  arguments: Record<string, unknown>; result?: Record<string, unknown>; reservedId: string; createdAt: number; updatedAt: number;
};
/** 轻量主会话摘要，旧聊天不会被隐式转换为 workbench 类型。 */
export type WorkbenchSession = {
  id: string; type: "workbench"; title: string; modelId: string; revision: number; workspaceId?: string | null;
  memory?: BuilderDesignMemory; currentTaskId?: string;
  lifecycle: "active" | "archived" | "deleted"; createdAt: number; updatedAt: number;
};
/** 当前投影只带近期回合；较早原文使用完整回合分页读取。 */
export type WorkbenchSessionView = WorkbenchSession & {
  turns: WorkbenchTurn[]; tasks: WorkbenchTask[]; resources: WorkbenchResource[]; operations: WorkbenchOperation[];
  history: { totalTurns: number; nextBefore?: number }; lastSequence: number;
};
/** 已提交事件的顺序在单个主会话内严格递增，游标回放不触发模型。 */
export type WorkbenchEvent = { sessionId: string; sequence: number; at: number } & (
  | { type: "session.updated"; session: WorkbenchSession }
  | { type: "turn.updated"; turn: WorkbenchTurn }
  | { type: "task.updated"; task: WorkbenchTask }
  | { type: "resource.linked"; turnId: string; resource: WorkbenchResource }
  | { type: "operation.updated"; operation: WorkbenchOperation }
);
/** 请求显式携带客户端稳定回合 ID 和当前修订，重复请求不重新执行。 */
/** 没有个人模型连接时仍可使用空间固定版本运行文件任务。 */
export const PERSONAL_WORKBENCH_FILE_MODEL = "space-csv";

/** BFF 向个人无工具模型执行入口提交的有限对话上下文。 */
export type PersonalWorkbenchTextInput = {
  runId: string;
  reference: string;
  messages: { role: "user" | "assistant"; content: string }[];
};

export type WorkbenchMessageInput = { turnId: string; revision: number; message: string; spaceRun?: AgentSpaceRunSelection; workflowRun?: SpaceWorkflowRunSelection; saveWorkflowDraft?: WorkbenchWorkflowDraftSelection; replayWorkflowRun?: string; fileIds?: string[] };
/** 创建主会话不调用模型，模型是否可运行仍由 Runtime 执行前检查。 */
export type WorkbenchCreateInput = { modelId: string; title: string; workspaceId?: string | null };
/** 移动会话时检查当前修订，传 null 移回最近。 */
export type WorkbenchWorkspaceInput = { revision: number; workspaceId: string | null };
/** 主会话列表使用不透明游标，历史与事件使用所属会话内的有序位置。 */
export type WorkbenchSessionPage = { items: WorkbenchSession[]; nextCursor?: string };
export type WorkbenchHistoryPage = { items: WorkbenchTurn[]; operations?: WorkbenchOperation[]; nextBefore?: number; totalTurns: number };
export type WorkbenchEventPage = { items: WorkbenchEvent[]; nextAfter?: number; lastSequence: number };
