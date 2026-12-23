import { Inject, Injectable } from "@nestjs/common";
import { type WorkbenchToolCall, type WorkbenchResource } from "@orbit/runtime-contracts";
import { SkillRegistryService } from "../skills/skill-registry.service.js";
import type { SkillRegistryItem } from "../skills/skill-types.js";
import { AgentProfileService } from "../agents/agent-profile.service.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import { WorkbenchAttachments } from "./workbench-attachments.service.js";
import type { WorkbenchGrant } from "./workbench-grants.service.js";
import { WorkbenchError } from "./workbench.errors.js";

/** Skill生命周期仍由Skill Hub负责；此层只校验会话引用、精确版本和卡片修订。 */
@Injectable()
export class WorkbenchSkillTools {
  private readonly importing = new Set<string>();
  constructor(@Inject(SkillRegistryService) private readonly skills: SkillRegistryService,
    @Inject(WorkbenchAttachments) private readonly attachments: WorkbenchAttachments,
    @Inject(AgentProfileService) private readonly agents: AgentProfileService,
    @Inject(WorkbenchStateService) private readonly state: WorkbenchStateService) {}
  async execute(call: WorkbenchToolCall, scope: WorkbenchGrant) {
    const args = call.arguments, empty: WorkbenchResource[] = [];
    const linked = this.state.get(scope.sessionId).resources;
    if (["import_skill_attachment", "install_skill", "bind_agent_skill"].includes(call.tool) && linked.length > 97) throw new WorkbenchError("WORKBENCH_LIMIT", "主会话资源接近上限，请开始新会话。", 429);
    if (call.tool === "get_skill_attachment" || call.tool === "import_skill_attachment") {
      const attachment = await this.attachments.getSkill(scope.sessionId, String(args.attachmentId));
      const { package: content, importedSha256: _receipt, ...metadata } = attachment;
      if (call.tool === "get_skill_attachment") return { data: { attachment: metadata, files: content.files.map(({ path }) => path), verified: true }, resources: empty };
      if (this.importing.has(attachment.skillId)) throw new WorkbenchError("WORKBENCH_BUSY", "该技能正在导入。", 409);
      this.importing.add(attachment.skillId);
      try {
        const existing = (await this.skills.listSkills()).find(item => item.id === attachment.skillId);
        if (existing && (!attachment.importedAt || existing.sourceType !== "custom" || existing.version !== attachment.version || existing.packageSha256 !== attachment.importedSha256)) throw new WorkbenchError("WORKBENCH_CONFLICT", "同ID技能已经存在，不能通过附件覆盖版本或来源。", 409);
        let skill = existing;
        if (!skill) {
          scope.controller.signal.throwIfAborted();
          const uploaded = await this.skills.uploadCustomSkill(content, true);
          if ("errors" in uploaded) throw new WorkbenchError("WORKBENCH_ATTACHMENT_INVALID", uploaded.errors.slice(0, 3).join("；").slice(0, 380));
          skill = uploaded; await this.attachments.imported(scope.sessionId, attachment.id, uploaded.packageSha256);
        }
        return { data: { skill: this.summary(skill), imported: true, installed: skill.installed }, resources: [{ type: "skill", id: skill.id, versionId: skill.version }] as WorkbenchResource[] };
      } finally { this.importing.delete(attachment.skillId); }
    }
    const rows = await this.skills.listSkills();
    if (call.tool === "list_skills") {
      const query = String(args.search ?? "").toLowerCase(), matches = rows.filter(item => `${item.id} ${item.name} ${item.description}`.toLowerCase().includes(query));
      return { data: { skills: matches.slice(0, 20).map(item => this.summary(item)), total: matches.length }, resources: empty };
    }
    const skill = rows.find(item => item.id === args.skillId);
    if (!skill) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "技能不存在，请先导入或在Skill Hub下载。", 404);
    if (args.version && args.version !== skill.version && args.version !== skill.installedVersion) throw new WorkbenchError("WORKBENCH_CONFLICT", "技能版本已变化，请重新读取目录。", 409);
    if (call.tool === "get_skill") return { data: { skill: this.summary(skill), permissions: skill.permissions, validationErrors: skill.validationErrors }, resources: empty };
    const resources: WorkbenchResource[] = [{ type: "skill", id: skill.id, versionId: String(args.version) }];
    scope.controller.signal.throwIfAborted();
    if (call.tool === "install_skill") {
      if (skill.installed && skill.installedVersion !== args.version) throw new WorkbenchError("WORKBENCH_CONFLICT", "已安装另一版本，请在Skill Hub明确调整。", 409);
      const installed = await this.skills.installSkill(skill.id, String(args.version));
      if (!installed || !installed.installed || installed.installedVersion !== args.version) throw new WorkbenchError("WORKBENCH_SKILL_FAILED", "技能安装未成功。", 400);
      return { data: { skill: this.summary(installed), installed: true }, resources };
    }
    if (call.tool === "bind_agent_skill") {
      const card = await this.agents.getAgent(String(args.agentId));
      if (!card) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "Agent不存在。", 404);
      if (card.revision !== args.revision) throw new WorkbenchError("WORKBENCH_CONFLICT", "Agent修订变化，请读取最新卡片。", 409);
      if (!args.remove && (!skill.installed || skill.installedVersion !== args.version)) throw new WorkbenchError("WORKBENCH_CONFLICT", "需要先安装所选精确版本。", 409);
      const old = card.skills.find(item => item.skillId === skill.id);
      if (old && old.version !== args.version) throw new WorkbenchError("WORKBENCH_CONFLICT", "卡片已绑定另一版本，请核对后调整。", 409);
      const bindings = card.skills.filter(item => item.skillId !== skill.id);
      if (!args.remove) bindings.push({ skillId: skill.id, version: String(args.version), sourceType: skill.sourceType, registrySource: skill.registrySource });
      const updated = await this.agents.updateAgent(card.id, { revision: card.revision, skills: bindings, skillIds: bindings.map(item => item.skillId) });
      if (!updated) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "Agent已不存在。", 404);
      return { data: { agentId: updated.id, revision: updated.revision, bindings: updated.skills, removed: Boolean(args.remove), requiresTest: true }, resources: [...resources, { type: "agent", id: updated.id, revision: updated.revision }] as WorkbenchResource[] };
    }
    if (call.tool !== "uninstall_skill") throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "未知技能操作。");
    if (!skill.installed || skill.installedVersion !== args.version) throw new WorkbenchError("WORKBENCH_CONFLICT", "当前安装状态或版本已变化。", 409);
    if ((await this.agents.listAgents()).some(card => card.skills.some(binding => binding.skillId === skill.id))) throw new WorkbenchError("WORKBENCH_CONFLICT", "仍有Agent卡片绑定该技能，请先解除绑定。", 409);
    const uninstalled = await this.skills.uninstallSkill(skill.id);
    if (!uninstalled || uninstalled.installed) throw new WorkbenchError("WORKBENCH_SKILL_FAILED", "卸载未成功。", 400);
    return { data: { skill: this.summary(uninstalled), uninstalled: true }, resources };
  }
  private summary(skill: SkillRegistryItem) {
    return { id: skill.id, name: skill.name, description: skill.description.slice(0, 240), version: skill.version, sourceType: skill.sourceType, registrySource: skill.registrySource, installed: skill.installed, installedVersion: skill.installedVersion, status: skill.status };
  }
}
