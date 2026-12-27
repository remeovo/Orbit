import { Inject, Injectable } from "@nestjs/common";
import { evaluationGateDecision, evaluationMetrics, type EvaluationEvidence } from "@orbit/runtime-contracts";
import { WORKFLOW_RUNS_REPOSITORY, type WorkflowRunsRepository } from "../workflow-runs/workflow-runs.types.js";
import { EvaluationRepository } from "./evaluation-repository.js";
import { EvaluationTargets } from "./evaluation-targets.js";
import { evaluationOutput } from "./evaluation-output.js";

const maxArtifactBytes = 12 * 1024 * 1024;

/** 从本机持久化的发布版本和已评分运行投影组装证据。 */
@Injectable()
export class EvaluationEvidenceService {
  constructor(
    @Inject(EvaluationRepository) private readonly evaluations: EvaluationRepository,
    @Inject(EvaluationTargets) private readonly targets: EvaluationTargets,
    @Inject(WORKFLOW_RUNS_REPOSITORY) private readonly runs: Pick<WorkflowRunsRepository, "getRun">,
  ) {}

  async export(id: string): Promise<EvaluationEvidence> {
    const report = this.evaluations.get(id);
    let remaining = maxArtifactBytes;
    function reserve(value: unknown) {
      const size = Buffer.byteLength(JSON.stringify(value));
      if (size > remaining) return false;
      remaining -= size;
      return true;
    }

    const versions: EvaluationEvidence["versions"] = [];
    for (const arm of report.arms) {
      const snapshot = await this.targets.snapshot(report.target, arm);
      versions.push(snapshot && reserve(snapshot) ? { arm: arm.key, status: "available", snapshot }
        : { arm: arm.key, status: snapshot ? "omitted_size_limit" : "unavailable" });
    }
    const runs = report.results.map((result): EvaluationEvidence["runs"][number] => {
      const runId = result.runId;
      if (result.status === "queued" || result.status === "running" || !result.runStatus) return { runId, status: "no_output" };
      const run = this.runs.getRun(runId);
      if (!run || run.status !== result.runStatus) return { runId, status: "unavailable" };
      const output = run.status === "succeeded" ? evaluationOutput(report.target.kind, run) : undefined;
      if (output === undefined) return { runId, status: "no_output" };
      return reserve(output) ? { runId, status: "available", output } : { runId, status: "omitted_size_limit" };
    });
    const gateDecision = evaluationGateDecision(report);
    return { schemaVersion: 1, exportedAt: Date.now(), report, gate: gateDecision.gate, gateDecision, metrics: evaluationMetrics(report), versions, runs };
  }
}
