import { Body, Controller, Get, Inject, Module, Param, Post, Query, Res, type DynamicModule } from "@nestjs/common";
import { evaluationGateDecision, evaluationMetrics } from "@orbit/runtime-contracts";
import type { ServerResponse } from "node:http";
import { respondWorkflowRun } from "../workflow-runs/workflow-runs.controller.js";
import { EvaluationEvidenceService } from "./evaluation-evidence.js";
import { EvaluationRegressionSetsController } from "./evaluation-regression-sets.controller.js";
import { EvaluationRegressionSets } from "./evaluation-regression-sets.service.js";
import { EvaluationRepository } from "./evaluation-repository.js";
import { EvaluationTargets } from "./evaluation-targets.js";
import { EvaluationsService } from "./evaluations.service.js";

@Controller("/api/evaluations")
class EvaluationsController {
  constructor(
    @Inject(EvaluationsService) private readonly evaluations: EvaluationsService,
    @Inject(EvaluationEvidenceService) private readonly evidence: EvaluationEvidenceService,
  ) {}

  @Get() list(@Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => this.evaluations.list());
  }

  @Get("history") history(@Query("before") before: string | undefined, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => this.evaluations.history(before));
  }

  @Get(":id") get(@Param("id") id: string, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => this.evaluations.get(id));
  }

  @Get(":id/evidence") export(@Param("id") id: string, @Res() response: ServerResponse) {
    response.setHeader("Cache-Control", "no-store");
    return respondWorkflowRun(response, 200, () => this.evidence.export(id));
  }

  @Get(":id/gate") gate(@Param("id") id: string, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => {
      const report = this.evaluations.get(id);
      const gateDecision = evaluationGateDecision(report);
      return { id, gate: gateDecision.gate, gateDecision, completed: report.completed, total: report.total, samplesPerCase: report.samplesPerCase, metrics: evaluationMetrics(report) };
    });
  }

  @Post(":id/retest") retest(@Param("id") id: string, @Body() input: unknown, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 202, () => this.evaluations.retest(id, input));
  }

  @Post(":id/cancel") cancel(@Param("id") id: string, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 202, async () => this.evaluations.cancel(id));
  }

  @Post() create(@Body() input: unknown, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 202, () => this.evaluations.create(input));
  }
}

/** Local evaluation management and its persisted case runner. */
@Module({})
export class EvaluationsModule {
  static register(imports: DynamicModule[]): DynamicModule {
    return { module: EvaluationsModule, imports, controllers: [EvaluationRegressionSetsController, EvaluationsController],
      providers: [EvaluationsService, EvaluationEvidenceService, EvaluationRegressionSets, EvaluationRepository, EvaluationTargets], exports: [EvaluationsService] };
  }
}
