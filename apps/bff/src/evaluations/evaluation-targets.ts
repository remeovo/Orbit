import { Inject, Injectable } from "@nestjs/common";
import type { EvaluationArm, EvaluationTarget } from "@orbit/runtime-contracts";
import { collectVariableRefs, createContentHash, stableSerialize, type AgentVersion } from "@orbit/workflow-core";
import { createAgentTestWorkflow } from "../agents/agent-test-workflow.js";
import { AgentVersionNotFoundError, AgentVersionService } from "../agents/agent-version.service.js";
import { WorkflowRunControlError } from "../workflow-runs/workflow-runs.errors.js";
import { WorkflowRunsService } from "../workflow-runs/workflow-runs.service.js";
import { WORKFLOWS_REPOSITORY, type WorkflowsRepository } from "../workflows/workflows.repository.js";

function invalid(message: string): never {
  throw new WorkflowRunControlError(422, "EVALUATION_TARGET_INVALID", message);
}

const safeNodes = new Set(["start", "end", "agent", "llm", "condition", "template", "variable", "parallel", "merge"]);

function comparisonConfig(version: AgentVersion, skillId: string) {
  const { instructions, modelId, toolPolicy, outputMode, outputSchema, name, description } = version;
  return { name, description, instructions, modelId, toolPolicy, outputMode: outputMode ?? "prompt", outputSchema,
    bindings: version.skillPolicy.bindings.filter(binding => binding.skillId !== skillId) };
}

/** Resolves only server-owned versions and admits the paths supported by isolated evaluation. */
@Injectable()
export class EvaluationTargets {
  constructor(
    @Inject(AgentVersionService) private readonly agents: Pick<AgentVersionService, "get">,
    @Inject(WORKFLOWS_REPOSITORY) private readonly workflows: Pick<WorkflowsRepository, "getVersion">,
    @Inject(WorkflowRunsService) private readonly runs: Pick<WorkflowRunsService, "start" | "startAgentTest">,
  ) {}

  async resolve(target: EvaluationTarget): Promise<EvaluationArm[]> {
    if (target.kind === "workflow") {
      const baseline = this.workflow(target.id, target.baseline);
      const candidate = this.workflow(target.id, target.candidate);
      return [this.arm("baseline", baseline), this.arm("candidate", candidate)];
    }
    const baseline = this.agent(target.id, target.baseline);
    const candidate = this.agent(target.id, target.candidate);
    if (target.kind === "agent") return [this.arm("baseline", baseline), this.arm("candidate", candidate)];

    const before = baseline.skillPolicy.bindings.find(binding => binding.skillId === target.skillId);
    const after = candidate.skillPolicy.bindings.find(binding => binding.skillId === target.skillId);
    if (!before || !after || before.version === after.version) invalid("两个 Agent 版本须分别绑定待评测 Skill 的不同固定版本。");
    if (stableSerialize(comparisonConfig(baseline, target.skillId)) !== stableSerialize(comparisonConfig(candidate, target.skillId))) {
      invalid("Skill 对比要求除待评测的 Skill 绑定外，两个 Agent 版本的配置相同。");
    }
    // Keep the order of instructions and other skills identical in the three arms.
    if (baseline.skillPolicy.bindings.findIndex(binding => binding.skillId === target.skillId)
      !== candidate.skillPolicy.bindings.findIndex(binding => binding.skillId === target.skillId)) invalid("两个版本中被评测 Skill 的绑定顺序须相同。");
    const control = await this.control(baseline, target.skillId);
    return [this.arm("control", control), this.arm("baseline", baseline, before.version), this.arm("candidate", candidate, after.version)];
  }

  async start(target: EvaluationTarget, arm: EvaluationArm, inputs: Record<string, unknown>, runId: string) {
    if (target.kind === "workflow") {
      const version = this.workflow(target.id, arm.versionId);
      if (version.contentHash !== arm.contentHash) invalid("Workflow 执行版本已经变更。");
      return this.runs.start({ workflowId: target.id, versionId: arm.versionId, mode: "production", inputs }, runId);
    }
    const base = this.agent(target.id, arm.key === "control" ? target.baseline : arm.versionId);
    const version = arm.key === "control" && target.kind === "skill" ? await this.control(base, target.skillId) : base;
    if (version.contentHash !== arm.contentHash) invalid("Agent 执行版本已经变更。");
    return this.runs.startAgentTest(createAgentTestWorkflow(version, inputs), version, { testInputs: inputs }, runId);
  }

  private arm(key: EvaluationArm["key"], version: { id: string; version: number; contentHash: string }, skillVersion?: string): EvaluationArm {
    return { key, versionId: version.id, version: version.version, contentHash: version.contentHash, ...(skillVersion ? { skillVersion } : {}) };
  }

  private async control(version: AgentVersion, skillId: string): Promise<AgentVersion> {
    const skillPolicy = { bindings: version.skillPolicy.bindings.filter(binding => binding.skillId !== skillId) };
    const contentHash = await createContentHash({ base: version.contentHash, skillPolicy, purpose: "evaluation-control" });
    return { ...version, id: `evaluation-${contentHash}`, contentHash, skillPolicy };
  }

  private agent(id: string, versionId: string) {
    let version: AgentVersion;
    try { version = this.agents.get(versionId); }
    catch (error) { if (error instanceof AgentVersionNotFoundError) invalid("Agent 发布版本不存在。"); throw error; }
    if (version.agentProfileId !== id) invalid("Agent 版本与评测对象不匹配。");
    if (!version.modelId?.trim() || version.toolPolicy.allowedToolIds.length) invalid("首版评测仅支持显式指定模型且未授权工具的 Agent 版本。");
    if (version.skillPolicy.bindings.some(binding => !binding.version.trim() || binding.version === "latest")) invalid("评测要求所有 Skill 绑定固定版本。");
    return version;
  }

  private workflow(id: string, versionId: string) {
    const version = this.workflows.getVersion(id, versionId);
    if (!version) invalid("Workflow 发布版本不存在。");
    for (const node of version.nodes) {
      if (node.kind !== "builtin" || !safeNodes.has(node.type)) invalid(`评测暂不支持节点「${node.label}」的 ${node.type} 类型。`);
      if (collectVariableRefs(node.config).some(ref => ref.scope === "environment" || ref.scope === "secret" || ref.scope === "system")) {
        invalid(`节点「${node.label}」依赖宿主上下文，评测仅支持固定用例输入。`);
      }
      if (node.type === "agent") this.agent(node.config.agentProfileId, node.config.agentVersionId);
      if (node.type === "llm" && !node.config.model.trim()) invalid(`节点「${node.label}」需要指定模型。`);
    }
    return version;
  }
}
