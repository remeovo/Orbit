import { WORKBENCH_FILE_LIMITS } from "./workbench-files.js";
import { assertWorkflowInputBudget } from "@orbit/workflow-core";
import { SPACE_WORKFLOW_FILE_LIMIT, SPACE_WORKFLOW_FILES_INPUT, type WorkbenchCreateInput, type WorkbenchMessageInput, type WorkbenchSession, type WorkbenchResource, type WorkbenchWorkspaceInput } from "./workbench.js";

function record(value: unknown, keys: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Error("主会话输入包含无效字段。");
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`文本必填且不能超过 ${max} 字符。`);
  return value.trim();
}
/** 稳定标识仅接受普通 ID，不能将路径或空白作为任务/回合身份。 */
export function workbenchId(value: unknown) {
  if (typeof value !== "string" || !/^[\w-]{1,200}$/.test(value)) throw new Error("主会话标识无效。");
  return value;
}
/** 校验非负整数与部署级分页上限，不静默截断非法值。 */
export function workbenchInteger(value: unknown, max = Number.MAX_SAFE_INTEGER) {
  if ((typeof value !== "string" && typeof value !== "number") || String(value).trim() === "" || !Number.isSafeInteger(Number(value)) || Number(value) < 0 || Number(value) > max) throw new Error("主会话整数参数无效。");
  return Number(value);
}
/** 创建参数不接受身份、工具白名单或执行状态。 */
export function parseWorkbenchCreate(value: unknown): WorkbenchCreateInput {
  const input = record(value, ["modelId", "title", "workspaceId"]);
  return { modelId: text(input.modelId, 200), title: input.title === undefined ? "新任务" : text(input.title, 120),
    ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId === null ? null : workbenchId(input.workspaceId) }) };
}
/** 请求 ID 与修订在幂等核对之前保持原语义；只规范化消息首尾空白。 */
export function parseWorkbenchMessage(value: unknown): WorkbenchMessageInput {
  const input = record(value, ["turnId", "revision", "message", "spaceRun", "workflowRun", "saveWorkflowDraft", "replayWorkflowRun", "fileIds"]);
  if (typeof input.revision !== "number") throw new Error("revision 必须为整数。");
  const ids = input.fileIds;
  if (ids !== undefined && (!Array.isArray(ids) || ids.length > WORKBENCH_FILE_LIMITS.maxPerMessage || new Set(ids).size !== ids.length)) throw new Error("消息附件无效或数量超限。");
  const fileIds = Array.isArray(ids) ? ids.map(workbenchId) : [];
  if (fileIds.length && (input.spaceRun !== undefined || input.workflowRun !== undefined)) throw new Error("空间运行不能同时提交消息附件。");
  const result = { turnId: workbenchId(input.turnId), revision: workbenchInteger(input.revision), message: text(input.message, WORKBENCH_FILE_LIMITS.pasteThreshold), ...(fileIds.length ? { fileIds } : {}) };
  if (input.replayWorkflowRun !== undefined) {
    if (input.spaceRun !== undefined || input.workflowRun !== undefined || input.saveWorkflowDraft !== undefined || fileIds.length) {
      throw new Error("复跑只能使用原运行保存的输入。");
    }
    return { ...result, replayWorkflowRun: workbenchId(input.replayWorkflowRun) };
  }
  if (input.saveWorkflowDraft !== undefined) {
    if (input.spaceRun !== undefined || input.workflowRun !== undefined || fileIds.length) throw new Error("生成草稿不能同时运行任务或提交附件。");
    const draft = record(input.saveWorkflowDraft, ["taskId", "revision"]);
    if (typeof draft.revision !== "number") throw new Error("设计修订必须为整数。");
    return { ...result, saveWorkflowDraft: { taskId: workbenchId(draft.taskId), revision: workbenchInteger(draft.revision) } };
  }
  if (input.workflowRun !== undefined) {
    if (input.spaceRun !== undefined) throw new Error("每轮只能选择一种空间任务。");
    const selection = record(input.workflowRun, ["versionId", "inputs", "fileIds", "outputName"]);
    assertWorkflowInputBudget(selection.inputs);
    const inputs = selection.inputs as Record<string, unknown> | undefined;
    const fileIds = selection.fileIds;
    if (fileIds !== undefined && (!Array.isArray(fileIds) || !fileIds.length || fileIds.length > SPACE_WORKFLOW_FILE_LIMIT
      || new Set(fileIds).size !== fileIds.length || inputs && Object.hasOwn(inputs, SPACE_WORKFLOW_FILES_INPUT))) {
      throw new Error("请选择不同的空间文件，并保留 spaceFiles 输入字段。");
    }
    return { ...result, workflowRun: { versionId: workbenchId(selection.versionId),
      ...(inputs === undefined ? {} : { inputs }), ...(Array.isArray(fileIds) ? { fileIds: fileIds.map(workbenchId) } : {}),
      ...(selection.outputName === undefined ? {} : { outputName: text(selection.outputName, 120) }) } };
  }
  if (input.spaceRun === undefined) return result;
  const selection = record(input.spaceRun, ["versionId", "inputIds"]);
  if (!Array.isArray(selection.inputIds) || selection.inputIds.length < 1 || selection.inputIds.length > 2) throw new Error("请选择一份或两份 CSV。");
  const inputIds = selection.inputIds.map(id => text(id, 64));
  if (new Set(inputIds).size !== inputIds.length) throw new Error("请选择不同的 CSV。");
  return { ...result, message: text(input.message, 500), spaceRun: { versionId: text(selection.versionId, 64), inputIds } };
}
/** 一次最多读取 50 个会话、完整回合或事件，默认不包含已删除会话。 */
export function parseWorkbenchPage(value: unknown = {}) {
  const input = record(value, ["limit", "after", "before", "cursor", "lifecycle"]);
  const limit = input.limit === undefined ? 20 : workbenchInteger(input.limit, 50);
  if (!limit) throw new Error("分页大小必须为 1–50。");
  const lifecycle = input.lifecycle ?? "active";
  if (typeof lifecycle !== "string" || !["active", "archived", "deleted"].includes(lifecycle)) throw new Error("主会话状态无效。");
  return { limit, after: input.after === undefined ? 0 : workbenchInteger(input.after), lifecycle: lifecycle as WorkbenchSession["lifecycle"],
    ...(input.before === undefined ? {} : { before: workbenchInteger(input.before) }),
    ...(input.cursor === undefined ? {} : { cursor: text(input.cursor, 1000) }) };
}
/** 结果引用只承载公开身份，不能夹带配置、API Key 或宿主路径。 */
export function parseWorkbenchResource(value: unknown): WorkbenchResource {
  const input = record(value, ["type", "id", "revision", "versionId"]);
  if (typeof input.type !== "string" || !["agent", "workflow", "skill", "run"].includes(input.type)) throw new Error("资源类型无效。");
  return { type: input.type as WorkbenchResource["type"], id: text(input.id, 200),
    ...(input.revision === undefined ? {} : { revision: workbenchInteger(input.revision) }),
    ...(input.versionId === undefined ? {} : { versionId: text(input.versionId, 200) }) };
}

/** 生命周期变更必须绑定数值修订，不能携带其他状态或身份字段。 */
export function parseWorkbenchLifecycle(value: unknown) {
  const input = record(value, ["revision", "lifecycle"]);
  if (typeof input.revision !== "number") throw new Error("revision 必须为整数。");
  if (typeof input.lifecycle !== "string" || !["active", "archived", "deleted"].includes(input.lifecycle)) throw new Error("主会话状态无效。");
  return { revision: workbenchInteger(input.revision), lifecycle: input.lifecycle as WorkbenchSession["lifecycle"] };
}

/** 校验归属更新请求和预期修订。 */
export function parseWorkbenchWorkspace(value: unknown): WorkbenchWorkspaceInput {
  const input = record(value, ["revision", "workspaceId"]);
  if (typeof input.revision !== "number") throw new Error("revision 必须为整数。");
  return { revision: workbenchInteger(input.revision), workspaceId: input.workspaceId === null ? null : workbenchId(input.workspaceId) };
}
