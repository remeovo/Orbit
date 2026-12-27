import { Inject, Injectable } from "@nestjs/common";
import { agentEvaluationVersionIssue, missingEvaluationToolFixture, type EvaluationArm, type EvaluationCase, type EvaluationTarget } from "@orbit/runtime-contracts";
import { collectVariableRefs, createContentHash, stableSerialize, type AgentVersion, type WorkflowVersion } from "@orbit/workflow-core";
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

  async resolve(target: EvaluationTarget, cases: EvaluationCase[]): Promise<EvaluationArm[]> {
    if (target.kind === "workflow") {
      const baseline = this.workflow(target.id, target.baseline);
      const candidate = this.workflow(target.id, target.candidate);
      return [this.arm("baseline", baseline), this.arm("candidate", candidate)];
    }
    const candidate = this.agent(target.id, target.candidate, cases);
    if (target.mode === "single") return [this.arm("candidate", candidate)];
    const baseline = this.agent(target.id, target.baseline, cases);
    if (target.kind !== "skill") return [this.arm("baseline", baseline), this.arm("candidate", candidate)];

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

  async start(target: EvaluationTarget, arm: EvaluationArm, item: EvaluationCase, runId: string) {
    const { inputs, toolFixtures } = item;
    if (target.kind === "workflow") {
      const version = this.workflow(target.id, arm.versionId);
      if (version.contentHash !== arm.contentHash) invalid("Workflow 执行版本已经变更。");
      return this.runs.start({ workflowId: target.id, versionId: arm.versionId, mode: "production", inputs }, runId);
    }
    const version = arm.key === "control" && target.kind === "skill"
      ? await this.control(this.agent(target.id, target.baseline, [item]), target.skillId)
      : this.agent(target.id, arm.versionId, [item]);
    if (version.contentHash !== arm.contentHash) invalid("Agent 执行版本已经变更。");
    const followUps = item.followUps?.map(turn => turn.inputs);
    const fixtures = toolFixtures?.filter(fixture => version.toolPolicy.allowedToolIds.includes(fixture.toolId));
    return this.runs.startAgentTest(createAgentTestWorkflow(version, inputs, 1 + (followUps?.length ?? 0)), version, { testInputs: inputs }, runId,
      { evaluationToolFixtures: fixtures, evaluationFollowUps: followUps });
  }

  /** 读取固定版本证据。历史记录可用性不受当前执行准入规则影响。 */
  async snapshot(target: EvaluationTarget, arm: EvaluationArm) {
    let version: AgentVersion | WorkflowVersion | null;
    try {
      if (target.kind === "workflow") version = this.workflows.getVersion(target.id, arm.versionId);
      else {
        const source = this.agents.get(arm.key === "control" && target.kind === "skill" ? target.baseline : arm.versionId);
        if (source.agentProfileId !== target.id) return;
        version = arm.key === "control" && target.kind === "skill" ? await this.control(source, target.skillId) : source;
      }
    } catch (error) {
      if (error instanceof AgentVersionNotFoundError) return;
      throw error;
    }
    if (version?.id === arm.versionId && version.contentHash === arm.contentHash) return version;
  }

  private arm(key: EvaluationArm["key"], version: AgentVersion | WorkflowVersion, skillVersion?: string): EvaluationArm {
    return {
      key, versionId: version.id, version: version.version, contentHash: version.contentHash,
      ...(skillVersion ? { skillVersion } : {}),
      ...("agentProfileId" in version ? { modelId: version.modelId, outputMode: version.outputMode ?? "prompt" } : {}),
    };
  }

  private async control(version: AgentVersion, skillId: string): Promise<AgentVersion> {
    const skillPolicy = { bindings: version.skillPolicy.bindings.filter(binding => binding.skillId !== skillId) };
    const contentHash = await createContentHash({ base: version.contentHash, skillPolicy, purpose: "evaluation-control" });
    return { ...version, id: `evaluation-${contentHash}`, contentHash, skillPolicy };
  }

  private agent(id: string, versionId: string, cases?: EvaluationCase[]) {
    let version: AgentVersion;
    try { version = this.agents.get(versionId); }
    catch (error) { if (error instanceof AgentVersionNotFoundError) invalid("Agent 发布版本不存在。"); throw error; }
    if (version.agentProfileId !== id) invalid("Agent 版本与评测对象不匹配。");
    const issue = agentEvaluationVersionIssue(version, Boolean(cases));
    if (issue) invalid(`${issue}。`);
    for (const item of cases ?? []) {
      const missing = missingEvaluationToolFixture(version.toolPolicy.allowedToolIds, item.toolFixtures);
      if (missing) invalid(`用例「${item.name}」缺少 v${version.version} 授权工具 ${missing} 的夹具。`);
    }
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
