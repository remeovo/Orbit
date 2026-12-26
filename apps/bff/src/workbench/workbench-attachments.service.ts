import { Inject, Injectable } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { WORKBENCH_ATTACHMENT_LIMITS as limits, workbenchId, type WorkbenchAttachment, type WorkbenchWorkflowImportPreview } from "@orbit/runtime-contracts";
import { WorkflowResourceLimitError, type WorkflowDraft } from "@orbit/workflow-core";
import { LocalStoreService } from "../storage/local-store.service.js";
import { SkillValidatorService } from "../skills/skill-validator.service.js";
import type { SkillPackageInput } from "../skills/skill-types.js";
import { WorkflowNotFoundError, WorkflowValidationError } from "../workflows/workflows.errors.js";
import { WorkflowsService } from "../workflows/workflows.service.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import { WorkbenchError } from "./workbench.errors.js";

type SkillAttachment = Extract<WorkbenchAttachment, { kind: "skill" }>;
type WorkflowAttachment = Extract<WorkbenchAttachment, { kind: "workflow" }>;
// 原有 Skill 记录没有 kind，保留其存储键和读取兼容性。
type StoredSkill = Omit<SkillAttachment, "kind"> & { kind?: "skill"; package: SkillPackageInput; importedSha256?: string };
type StoredWorkflow = WorkflowAttachment & { package: unknown; targetDraftId: string };
type StoredAttachment = StoredSkill | StoredWorkflow;
const key = "workbench-skill-attachments";

/** 发布诊断允许引用待修复；画布仍需要可定位的节点和连线。 */
function assertCanvasStructure(graph: Pick<WorkflowDraft, "nodes" | "edges">) {
  const validId = (id: unknown) => typeof id === "string" && id.trim().length > 0;
  if (new Set(graph.nodes.map(node => node.id)).size !== graph.nodes.length || new Set(graph.edges.map(edge => edge.id)).size !== graph.edges.length
    || graph.edges.some(edge => !validId(edge.id) || !validId(edge.source.nodeId) || !validId(edge.source.portId) || !validId(edge.target.nodeId) || !validId(edge.target.portId))) {
    throw new WorkflowValidationError("Workflow JSON 的节点和连线必须有有效且唯一的 ID，端口引用不能为空。");
  }
  for (const node of graph.nodes) {
    if (!validId(node.id) || typeof node.label !== "string" || !Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y)) {
      throw new WorkflowValidationError("Workflow JSON 的画布节点缺少有效 ID、名称或坐标。");
    }
    if (node.kind === "builtin" && (node.type === "iteration" || node.type === "loop")) assertCanvasStructure(node.config.body);
  }
}

/** 会话附件持久化与校验边界。上传和预览均不会创建产品资源。 */
@Injectable()
export class WorkbenchAttachments {
  constructor(@Inject(LocalStoreService) private readonly store: LocalStoreService,
    @Inject(WorkbenchStateService) private readonly state: WorkbenchStateService,
    @Inject(SkillValidatorService) private readonly validator: SkillValidatorService,
    @Inject(WorkflowsService) private readonly workflows: WorkflowsService) {}

  async upload(sessionId: string, value: unknown) {
    this.editable(sessionId);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "附件参数无效。");
    const data = value as Record<string, unknown>;
    if (Object.keys(data).some(k => !["name", "package", "kind"].includes(k)) || typeof data.name !== "string" || !/^[^/\\\x00-\x1f]{1,120}\.json$/i.test(data.name)) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "只接受普通文件名的 JSON 附件。");
    const kind = data.kind ?? "skill";
    if (kind !== "skill" && kind !== "workflow") throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "附件类型必须是 Skill 或 Workflow。");
    const raw = JSON.stringify(data.package), bytes = Buffer.byteLength(raw ?? "", "utf8");
    if (bytes > limits.maxBytes) throw new WorkbenchError("WORKBENCH_ATTACHMENT_LIMIT", "JSON 附件不能超过 512 KiB。", 413);
    const now = Date.now(), sha256 = createHash("sha256").update(raw ?? "").digest("hex");
    const base = { id: randomUUID(), sessionId, name: data.name, bytes, sha256, createdAt: now, expiresAt: now + limits.ttlMs };
    const attachment: StoredAttachment = kind === "workflow"
      ? { ...base, kind, package: data.package, targetDraftId: randomUUID(), workflowName: this.preview(data.package).draft.name.slice(0, 120) }
      : { ...base, kind, ...this.validateSkill(data.package) };
    let saved = attachment;
    await this.store.updateSection<StoredAttachment[]>(key, [], rows => {
      this.editable(sessionId);
      const active = rows.filter(item => item.expiresAt > now);
      const existing = active.find(item => item.sessionId === sessionId && item.sha256 === sha256 && (item.kind ?? "skill") === kind);
      if (existing) { saved = existing; return active; }
      if (active.length >= limits.maxTotal || active.filter(item => item.sessionId === sessionId).length >= limits.maxPerSession) throw new WorkbenchError("WORKBENCH_ATTACHMENT_LIMIT", "附件数量达到上限，请移除不再需要的附件。", 429);
      return [...active, attachment];
    });
    return this.public(saved);
  }

  async list(sessionId: string) {
    this.state.get(sessionId);
    return (await this.store.readSection<StoredAttachment[]>(key, [])).filter(item => item.sessionId === sessionId && item.expiresAt > Date.now()).map(item => this.public(item));
  }

  async getSkill(sessionId: string, id: string) {
    const item = await this.get(sessionId, id);
    if (item.kind === "workflow") throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", "此附件是 Workflow JSON，请使用 Workflow 导入。");
    return { ...item, kind: "skill" as const };
  }

  async previewWorkflow(sessionId: string, id: string): Promise<WorkbenchWorkflowImportPreview> {
    const item = await this.getWorkflow(sessionId, id);
    const { draft, diagnostics, publishable } = this.preview(item.package);
    return {
      attachment: this.publicWorkflow(item), summary: draft.summary, publishable, diagnostics,
      nodes: draft.nodes.map(({ id, type, label }) => ({ id, type, label })),
      edges: draft.edges.map(({ id, source, target }) => ({ id, source, target })),
      workflowId: this.importedDraft(item)?.id,
    };
  }

  async importWorkflow(sessionId: string, id: string, signal: AbortSignal) {
    const item = await this.getWorkflow(sessionId, id);
    signal.throwIfAborted();
    const existing = this.importedDraft(item);
    if (existing) return existing;
    if (item.importedAt) throw new WorkbenchError("WORKBENCH_CONFLICT", "关联草稿已删除。请移除此附件，再重新上传并导入。", 409);
    const draft = this.workflows.importDraft(item.package, item.targetDraftId);
    await this.store.updateSection<StoredAttachment[]>(key, [], rows => rows.map(row => row.id === id && row.sessionId === sessionId ? { ...row, importedAt: draft.createdAt } : row));
    return draft;
  }

  async remove(sessionId: string, id: string) {
    this.editable(sessionId); await this.get(sessionId, id);
    await this.store.updateSection<StoredAttachment[]>(key, [], rows => { this.editable(sessionId); return rows.filter(item => !(item.sessionId === sessionId && item.id === id)); });
    return { removed: true };
  }

  async imported(sessionId: string, id: string, importedSha256: string) {
    await this.store.updateSection<StoredAttachment[]>(key, [], rows => rows.map(item => item.kind !== "workflow" && item.id === id && item.sessionId === sessionId ? { ...item, importedAt: Date.now(), importedSha256 } : item));
  }

  private async get(sessionId: string, id: string) {
    this.state.get(sessionId); workbenchId(id);
    const item = (await this.store.readSection<StoredAttachment[]>(key, [])).find(item => item.sessionId === sessionId && item.id === id);
    if (!item || item.expiresAt <= Date.now()) throw new WorkbenchError("WORKBENCH_ATTACHMENT_NOT_FOUND", "附件不存在、不属于此会话或已过期。", 404);
    if (createHash("sha256").update(JSON.stringify(item.package)).digest("hex") !== item.sha256) throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", "附件校验失败，请重新上传。");
    return item;
  }

  private async getWorkflow(sessionId: string, id: string) {
    const item = await this.get(sessionId, id);
    if (item.kind !== "workflow") throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", "此附件不是 Workflow JSON。");
    return item;
  }

  private importedDraft(item: StoredWorkflow) {
    try { return this.workflows.getDraft(item.targetDraftId); }
    catch (error) { if (!(error instanceof WorkflowNotFoundError)) throw error; }
  }

  private preview(value: unknown) {
    try {
      const result = this.workflows.previewImport(value);
      assertCanvasStructure(result.draft);
      return result;
    }
    catch (error) {
      if (error instanceof WorkflowResourceLimitError) throw new WorkbenchError(error.statusCode === 400 ? "WORKBENCH_ATTACHMENT_INVALID" : "WORKBENCH_ATTACHMENT_LIMIT", error.message, error.statusCode);
      if (error instanceof WorkflowValidationError) throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", error.message);
      if (error instanceof TypeError) throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", "Workflow JSON 的节点、连线或配置结构无效。");
      throw error;
    }
  }

  private validateSkill(content: unknown) {
    if (!content || typeof content !== "object" || Array.isArray(content) || Object.keys(content).some(k => !["skillPackageVersion", "files"].includes(k)) || !("files" in content) || !Array.isArray(content.files) || content.files.some(file => !file || typeof file !== "object" || Array.isArray(file) || Object.keys(file).some(k => !["path", "content"].includes(k)) || typeof file.path !== "string" || typeof file.content !== "string")) throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", "技能包只能包含files及可选包版本，文件必须包含path和content文本。");
    const result = this.validator.validatePackage(content);
    if (!result.ok) throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", result.errors.slice(0, 3).join("；").slice(0, 380));
    const { id, version, name, description } = result.package.manifest;
    return { package: content as SkillPackageInput, skillId: id, version, skillName: name, description: description.slice(0, 240) };
  }

  private publicWorkflow({ package: _package, targetDraftId: _draft, ...item }: StoredWorkflow): WorkflowAttachment { return item; }
  private public(item: StoredAttachment): WorkbenchAttachment {
    if (item.kind === "workflow") return this.publicWorkflow(item);
    const { package: _package, importedSha256: _receipt, ...metadata } = item;
    return { ...metadata, kind: "skill" };
  }

  private editable(sessionId: string) {
    const session = this.state.get(sessionId);
    if (session.lifecycle !== "active") throw new WorkbenchError("WORKBENCH_READ_ONLY", "只读会话不能更改附件。", 409);
    if (session.turns.some(turn => turn.status === "running")) throw new WorkbenchError("WORKBENCH_BUSY", "请等待当前回合结束后再更改附件。", 409);
  }
}
