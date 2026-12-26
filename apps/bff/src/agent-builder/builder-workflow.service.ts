import { Inject, Injectable } from "@nestjs/common";
import { createContentHash, normalizeAgentConfiguration, normalizeWorkflowDraft, stableSerialize, topologicalSort, type AgentVersion, type WorkflowDraft, type WorkflowNode } from "@orbit/workflow-core";
import { agentBuilderPrompt, previewBuilderWorkflowDesign, parseBuilderWorkflowDesign, type AgentBuilderSession, type BuilderWorkflowDesign } from "@orbit/runtime-contracts";
import { AgentBuilderService, AgentBuilderError } from "./agent-builder.service.js";
import { AgentProfileService } from "../agents/agent-profile.service.js";
import { AgentVersionService } from "../agents/agent-version.service.js";
import { AgentWorkbenchService } from "../agents/agent-workbench.service.js";
import { WorkflowRunsService } from "../workflow-runs/workflow-runs.service.js";
import { WorkflowsService } from "../workflows/workflows.service.js";

/** 显式产品操作：设计确认、补角色、独立试跑、绑定固定版本和创建可编辑草稿。 */
@Injectable()
export class BuilderWorkflowService {
  constructor(@Inject(AgentBuilderService) private readonly builder: AgentBuilderService,
    @Inject(AgentProfileService) private readonly agents: AgentProfileService,
    @Inject(AgentVersionService) private readonly versions: AgentVersionService,
    @Inject(AgentWorkbenchService) private readonly workbench: AgentWorkbenchService,
    @Inject(WorkflowRunsService) private readonly runs: WorkflowRunsService,
    @Inject(WorkflowsService) private readonly workflows: WorkflowsService) {}

  /** 人工细调仍检查目录与修订，不调用模型。 */
  async update(id: string, revision: number, value: unknown) {
    return this.builder.editSession(id, revision, async current => {
      if (current.mode !== "workflow") throw new AgentBuilderError("BUILDER_INVALID", "该会话不是流程设计。");
      const workflowDesign = parseBuilderWorkflowDesign(value);
      const catalog = await this.builder.catalog();
      for (const role of workflowDesign.roles) {
        if (role.agentVersionId) this.versions.get(role.agentVersionId);
        if (role.plan && (!catalog.models.some(model => model.reference === role.plan!.modelId) || role.plan.skillIds.some(skillId => !catalog.skills.some(skill => skill.id === skillId)))) throw new AgentBuilderError("BUILDER_INVALID", "角色模型或技能已不可用。");
      }
      const preview = previewBuilderWorkflowDesign(workflowDesign, catalog.agents);
      if (!preview.ok) throw new AgentBuilderError("BUILDER_INVALID", preview.diagnostics.filter(item => item.severity === "error").slice(0, 3).map(item => item.message).join("；"));
      return { ...current, workflowDesign, title: workflowDesign.draft.name };
    });
  }
  /** 将独立配置任务的精确试跑产物固定并绑定角色；不绕过原图校验或复用旧配置测试。 */
  async bindTestedRole(id: string, revision: number, roleId: string, agentId: string, agentRevision: number, runId: string) {
    return this.builder.editSession(id, revision, async current => {
      const design = this.requireWorkflow(current), role = design.roles.find(item => item.id === roleId);
      if (!role) throw new AgentBuilderError("BUILDER_INVALID", "流程角色不存在。");
      const snapshot = await this.versions.draftSnapshot(agentId, agentRevision), run = await this.runs.get(runId);
      const test = this.workbench.history(agentId).find(item => item.run.id === runId);
      if (!test || run.status !== "succeeded" || test.configuration.contentHash !== snapshot.contentHash
        || role.plan && stableSerialize(run.inputs.testInputs ?? {}) !== stableSerialize(role.testInputs ?? {})) throw new AgentBuilderError("BUILDER_WORKFLOW_TEST_FAILED", "角色当前配置和测试输入尚未独立验证通过。");
      // 发布前先用同一快照契约校验绑定；无效映射不能留下未关联的发布副作用。
      const candidate = parseBuilderWorkflowDesign({ ...design, roles: design.roles.map(item => item.id === roleId ? { id: item.id, purpose: item.purpose, agentVersionId: snapshot.id } : item) });
      const candidateReferences = candidate.roles.flatMap(item => item.agentVersionId ? [{ ...(item.id === roleId ? snapshot : this.versions.get(item.agentVersionId)), agentVersionId: item.agentVersionId }] : []);
      if (!previewBuilderWorkflowDesign(candidate, candidateReferences).ok) throw new AgentBuilderError("BUILDER_WORKFLOW_GRAPH_INVALID", "角色输出契约与流程映射不兼容，未发布版本，原设计保留。");
      const version = this.versions.list(agentId).find(item => item.contentHash === snapshot.contentHash) ?? await this.versions.publish(agentId, { releaseNotes: "主助手：独立试跑通过后绑定流程角色" });
      if (version.contentHash !== snapshot.contentHash) throw new AgentBuilderError("BUILDER_CONFLICT", "角色固定版本时配置变化，原设计保留。", 409);
      const workflowDesign = parseBuilderWorkflowDesign({ ...design, roles: design.roles.map(item => item.id === roleId ? { id: item.id, purpose: item.purpose, agentVersionId: version.id } : item) });
      const references = workflowDesign.roles.flatMap(item => item.agentVersionId ? [{ ...this.versions.get(item.agentVersionId), agentVersionId: item.agentVersionId }] : []);
      if (!previewBuilderWorkflowDesign(workflowDesign, references).ok) throw new AgentBuilderError("BUILDER_WORKFLOW_GRAPH_INVALID", "绑定后的输出契约或图映射不兼容，原设计保留。");
      return { ...current, workflowDesign };
    });
  }
  /** 只补缺少的角色；计划变化后保留旧卡片，创建新的候选避免覆盖人工修改。 */
  async prepareRole(id: string, revision: number, roleId: string) {
    return this.builder.editSession(id, revision, async current => {
      const design = this.requireWorkflow(current), role = design.roles.find(role => role.id === roleId);
      if (!role?.plan) throw new AgentBuilderError("BUILDER_INVALID", "该角色已复用固定版本或不存在。");
      const planHash = await createContentHash({ plan: role.plan, testInputs: role.testInputs });
      const existing = current.workflowRoles?.find(state => state.roleId === roleId && state.planHash === planHash);
      if (existing) return current;
      const catalog = await this.builder.catalog();
      if (!catalog.models.some(model => model.reference === role.plan!.modelId) || role.plan.skillIds.some(skillId => !catalog.skills.some(skill => skill.id === skillId))) throw new AgentBuilderError("BUILDER_INVALID", "角色模型或技能不可用。");
      // 预留确定性 ID；保存失败重试不会重复创建卡片，也不会覆盖已有卡片。
      const agentId = `builder-${current.id}-${roleId}-${planHash.slice(0, 12)}`;
      const agent = await this.agents.getAgent(agentId);
      if (!agent) await this.agents.createAgent({ name: role.plan.name, description: role.plan.description, systemPrompt: agentBuilderPrompt(role.plan), skillIds: role.plan.skillIds, configuration: { ...normalizeAgentConfiguration(undefined), modelId: role.plan.modelId } }, agentId);
      return { ...current, workflowRoles: [...(current.workflowRoles ?? []).filter(state => state.roleId !== roleId), { roleId, planHash, agentId }] };
    });
  }
  /** 记录实际 Runtime run ID，不将启动成功或 AI 文字当作测试通过。 */
  async testRole(id: string, revision: number, roleId: string) {
    return this.builder.editSession(id, revision, async current => {
      const design = this.requireWorkflow(current), role = design.roles.find(role => role.id === roleId);
      const state = current.workflowRoles?.find(state => state.roleId === roleId);
      if (!role?.plan || !state || state.planHash !== await createContentHash({ plan: role.plan, testInputs: role.testInputs })) throw new AgentBuilderError("BUILDER_WORKFLOW_ROLE_MISSING", "请先创建当前配置的角色草稿。");
      const snapshot = await this.versions.draftSnapshot(state.agentId);
      if (!this.matchesRole(snapshot, role.plan)) throw new AgentBuilderError("BUILDER_CONFLICT", "角色卡片已被修改，请重新设计或从卡片调整后再验证。", 409);
      if (state.runId) {
        const previous = await this.runs.get(state.runId);
        if (["queued", "running", "waiting"].includes(previous.status)) throw new AgentBuilderError("BUILDER_BUSY", "该角色已有独立测试进行中，请刷新结果。", 409);
      }
      const recovered = !state.runId ? this.workbench.history(state.agentId).find(test => test.configuration.contentHash === snapshot.contentHash && stableSerialize(test.run.inputs.testInputs ?? {}) === stableSerialize(role.testInputs ?? {})) : undefined;
      const result = recovered ?? await this.workbench.test(state.agentId, { inputs: role.testInputs });
      return { ...current, workflowRoles: current.workflowRoles!.map(item => item.roleId === roleId ? { ...item, runId: result.run.id, versionId: undefined } : item) };
    });
  }
  /** 查询与固定当前精确配置的真实试跑结果，再生成流程。 */
  async status(id: string) {
    const current = await this.builder.get(id); const design = this.requireWorkflow(current);
    const roles = await Promise.all(design.roles.map(async role => {
      if (role.agentVersionId) { this.versions.get(role.agentVersionId); return { roleId: role.id, status: "reused", versionId: role.agentVersionId }; }
      const state = current.workflowRoles?.find(state => state.roleId === role.id);
      if (!state || state.planHash !== await createContentHash({ plan: role.plan, testInputs: role.testInputs })) return { roleId: role.id, status: "missing" };
      const card = await this.agents.getAgent(state.agentId);
      if (!card) return { roleId: role.id, status: "configuration_changed", agentId: state.agentId, error: "角色卡片已删除，请恢复配置或重新设计角色。" };
      const snapshot = await this.versions.draftSnapshot(state.agentId);
      if (!role.plan || !this.matchesRole(snapshot, role.plan)) return { roleId: role.id, status: "configuration_changed", agentId: state.agentId, error: "角色配置已变化，旧试跑不代表当前配置通过。" };
      if (!state.runId) return { roleId: role.id, status: "draft", agentId: state.agentId };
      const test = this.workbench.history(state.agentId).find(test => test.run.id === state.runId);
      if (!test || test.configuration.contentHash !== snapshot.contentHash || stableSerialize(test.run.inputs.testInputs ?? {}) !== stableSerialize(role.testInputs ?? {})) return { roleId: role.id, status: "configuration_changed", agentId: state.agentId, error: "测试配置或输入已变化，请重新独立验证。" };
      const run = await this.runs.get(state.runId);
      return { roleId: role.id, status: run.status, agentId: state.agentId, runId: run.id, error: run.error?.message, output: run.output };
    }));
    return { roles };
  }
  async materialize(id: string, revision: number) {
    return this.builder.editSession(id, revision, async current => {
      const design = this.requireWorkflow(current);
      if (design.openQuestions.length) throw new AgentBuilderError("BUILDER_WORKFLOW_PENDING", `请先确认：${design.openQuestions[0]}${design.openQuestions.length > 1 ? ` 其余 ${design.openQuestions.length - 1} 个问题见设计方案。` : ""}`);
      // 旧会话也重新经过助手产物校验，避免升级前保存的错误映射绕过新门禁。
      const references = design.roles.flatMap(role => role.agentVersionId ? [{ ...this.versions.get(role.agentVersionId), agentVersionId: role.agentVersionId }] : []);
      const candidate = previewBuilderWorkflowDesign(design, references);
      if (!candidate.ok) throw new AgentBuilderError("BUILDER_WORKFLOW_GRAPH_INVALID", candidate.errors.slice(0, 3).join("；"));
      if (current.workflowDraftId) {
        const existing = this.workflows.listDrafts().find(draft => draft.id === current.workflowDraftId);
        if (existing?.metadata?.builderDesignHash === await createContentHash(design)) return current;
      }
      const resolved = new Map<string, AgentVersion>();
      for (const role of design.roles) {
        if (role.agentVersionId) { resolved.set(role.id, this.versions.get(role.agentVersionId)); continue; }
        const state = current.workflowRoles?.find(state => state.roleId === role.id);
        if (!state?.runId || state.planHash !== await createContentHash({ plan: role.plan, testInputs: role.testInputs })) throw new AgentBuilderError("BUILDER_WORKFLOW_PENDING", `角色 ${role.id} 尚未独立验证当前配置。`);
        const snapshot = await this.versions.draftSnapshot(state.agentId), run = await this.runs.get(state.runId);
        const test = this.workbench.history(state.agentId).find(test => test.run.id === state.runId);
        if (run.status !== "succeeded" || !test || test.configuration.contentHash !== snapshot.contentHash || !role.plan || !this.matchesRole(snapshot, role.plan)) throw new AgentBuilderError("BUILDER_WORKFLOW_TEST_FAILED", `角色 ${role.id} 试跑未通过或配置已变化。`);
        // 相同内容复用既有版本，重复生成不创建新发布记录。
        const version = this.versions.list(state.agentId).find(version => version.contentHash === snapshot.contentHash) ?? await this.versions.publish(state.agentId, { releaseNotes: "搭建助手：当前配置独立验证后固定" });
        if (version.contentHash !== snapshot.contentHash) throw new AgentBuilderError("BUILDER_CONFLICT", "角色在固定版本时被修改，未绑定未经验证的配置。", 409);
        resolved.set(role.id, version);
      }
      const designHash = await createContentHash(design);
      const draft = this.resolveDraft(design, resolved, `builder-workflow-${current.id}-${designHash.slice(0, 12)}`, designHash);
      const preview = this.workflows.previewImport(draft);
      if (!preview.publishable) throw new AgentBuilderError("BUILDER_WORKFLOW_GRAPH_INVALID", `Workflow 校验失败：${preview.diagnostics.filter(item => item.severity === "error").slice(0, 4).map(item => item.message).join("；")}`);
      // 新设计生成新草稿，不覆盖用户已在画布上精调的成果。
      const present = this.workflows.listDrafts().find(item => item.id === draft.id);
      if (!present) this.workflows.createDraft(draft);
      return { ...current, workflowDraftId: draft.id, workflowRoles: (current.workflowRoles ?? []).map(state => ({ ...state, versionId: resolved.get(state.roleId)?.id })) };
    });
  }
  private requireWorkflow(session: AgentBuilderSession) {
    if (session.mode !== "workflow") throw new AgentBuilderError("BUILDER_INVALID", "该会话不是 Workflow 设计。");
    if (!session.workflowDesign) throw new AgentBuilderError("BUILDER_WORKFLOW_PENDING", "请先通过对话形成流程设计。");
    return parseBuilderWorkflowDesign(session.workflowDesign);
  }
  private matchesRole(snapshot: AgentVersion, plan: NonNullable<BuilderWorkflowDesign["roles"][number]["plan"]>) {
    return snapshot.name === plan.name && snapshot.description === plan.description && snapshot.instructions.join("\n") === agentBuilderPrompt(plan) && snapshot.modelId === plan.modelId
      && snapshot.toolPolicy.allowedToolIds.length === 0 && JSON.stringify(snapshot.outputSchema) === JSON.stringify(normalizeAgentConfiguration(undefined).outputSchema)
      && JSON.stringify(snapshot.skillPolicy.bindings.map(skill => skill.skillId).sort()) === JSON.stringify([...plan.skillIds].sort());
  }
  private resolveDraft(design: BuilderWorkflowDesign, versions: Map<string, AgentVersion>, id: string, designHash: string): WorkflowDraft {
    const now = Date.now();
    const nodes = design.draft.nodes.map((node): WorkflowNode => {
      if (node.kind !== "builtin" || node.type !== "agent") return node;
      const version = versions.get(node.config.agentProfileId.slice(5));
      if (!version) throw new AgentBuilderError("BUILDER_INVALID", "节点角色未解析。");
      return { ...node, config: { ...node.config, agentProfileId: version.agentProfileId, agentVersionId: version.id, outputSchema: structuredClone(version.outputSchema), memory: { isolation: "node-run" as const, shareThread: false } } };
    });
    const layers = new Map<string, number>();
    for (const nodeId of topologicalSort(nodes, design.draft.edges)) {
      const parents = design.draft.edges.filter(edge => edge.target.nodeId === nodeId).map(edge => layers.get(edge.source.nodeId) ?? 0);
      layers.set(nodeId, parents.length ? Math.max(...parents) + 1 : 0);
    }
    const positioned = nodes.map(node => {
      const layer = layers.get(node.id) ?? 0, siblings = nodes.filter(item => layers.get(item.id) === layer);
      return { ...node, position: { x: (siblings.findIndex(item => item.id === node.id) - (siblings.length - 1) / 2) * 340, y: layer * 220 } };
    });
    return normalizeWorkflowDraft({ ...design.draft, id, revision: 0, createdAt: now, updatedAt: now, nodes: positioned, metadata: { builderSessionId: id, builderDesignHash: designHash } });
  }
}
