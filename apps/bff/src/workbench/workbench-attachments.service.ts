import { Inject, Injectable } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { WORKBENCH_ATTACHMENT_LIMITS as limits, workbenchId, type WorkbenchAttachment } from "@orbit/runtime-contracts";
import { LocalStoreService } from "../storage/local-store.service.js";
import { SkillValidatorService } from "../skills/skill-validator.service.js";
import type { SkillPackageInput } from "../skills/skill-types.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import { WorkbenchError } from "./workbench.errors.js";

type StoredAttachment = WorkbenchAttachment & { package: SkillPackageInput; importedSha256?: string };
const key = "workbench-skill-attachments";
/** 会话附件持久化与校验边界，不接受服务器路径；本地主助手仍由统一门禁限制为单用户模式。 */
@Injectable()
export class WorkbenchAttachments {
  constructor(@Inject(LocalStoreService) private readonly store: LocalStoreService,
    @Inject(WorkbenchStateService) private readonly state: WorkbenchStateService,
    @Inject(SkillValidatorService) private readonly validator: SkillValidatorService) {}
  async upload(sessionId: string, value: unknown) {
    this.editable(sessionId);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "附件参数无效。");
    const data = value as Record<string, unknown>;
    if (Object.keys(data).some(k => !["name", "package"].includes(k)) || typeof data.name !== "string" || !/^[^/\\\x00-\x1f]{1,120}\.json$/i.test(data.name)) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "只接受普通文件名的 JSON 技能包。");
    const raw = JSON.stringify(data.package), bytes = Buffer.byteLength(raw ?? "", "utf8");
    if (bytes > limits.maxBytes) throw new WorkbenchError("WORKBENCH_ATTACHMENT_LIMIT", "技能包不能超过512 KiB。", 413);
    const content = data.package;
    if (!content || typeof content !== "object" || Array.isArray(content) || Object.keys(content).some(k => !["skillPackageVersion", "files"].includes(k)) || !("files" in content) || !Array.isArray(content.files) || content.files.some(file => !file || typeof file !== "object" || Array.isArray(file) || Object.keys(file).some(k => !["path", "content"].includes(k)) || typeof file.path !== "string" || typeof file.content !== "string")) throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", "技能包只能包含files及可选包版本，文件必须包含path和content文本。");
    const result = this.validator.validatePackage(content);
    if (!result.ok) throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", result.errors.slice(0, 3).join("；").slice(0, 380));
    const manifest = result.package.manifest, now = Date.now(), sha256 = createHash("sha256").update(raw).digest("hex");
    const attachment: StoredAttachment = { id: randomUUID(), sessionId, name: data.name, bytes, sha256, skillId: manifest.id, version: manifest.version, skillName: manifest.name, description: manifest.description.slice(0, 240), createdAt: now, expiresAt: now + limits.ttlMs, package: data.package as SkillPackageInput };
    let saved = attachment;
    await this.store.updateSection<StoredAttachment[]>(key, [], rows => {
      this.editable(sessionId);
      const active = rows.filter(item => item.expiresAt > now);
      const existing = active.find(item => item.sessionId === sessionId && item.sha256 === sha256);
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
  async get(sessionId: string, id: string) {
    this.state.get(sessionId); workbenchId(id);
    const item = (await this.store.readSection<StoredAttachment[]>(key, [])).find(item => item.sessionId === sessionId && item.id === id);
    if (!item || item.expiresAt <= Date.now()) throw new WorkbenchError("WORKBENCH_ATTACHMENT_NOT_FOUND", "附件不存在、不属于此会话或已过期。", 404);
    if (createHash("sha256").update(JSON.stringify(item.package)).digest("hex") !== item.sha256) throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", "附件校验失败，请重新上传。");
    return item;
  }
  async remove(sessionId: string, id: string) {
    this.editable(sessionId); await this.get(sessionId, id);
    await this.store.updateSection<StoredAttachment[]>(key, [], rows => { this.editable(sessionId); return rows.filter(item => !(item.sessionId === sessionId && item.id === id)); });
    return { removed: true };
  }
  async imported(sessionId: string, id: string, importedSha256: string) {
    await this.store.updateSection<StoredAttachment[]>(key, [], rows => rows.map(item => item.id === id && item.sessionId === sessionId ? { ...item, importedAt: Date.now(), importedSha256 } : item));
  }
  private public({ package: _package, importedSha256: _receipt, ...item }: StoredAttachment): WorkbenchAttachment { return item; }
  private editable(sessionId: string) {
    const session = this.state.get(sessionId);
    if (session.lifecycle !== "active") throw new WorkbenchError("WORKBENCH_READ_ONLY", "只读会话不能更改附件。", 409);
    if (session.turns.some(turn => turn.status === "running")) throw new WorkbenchError("WORKBENCH_BUSY", "请等待当前回合结束后再更改附件。", 409);
  }
}
