import { Body, Controller, Get, Inject, Module, Param, Post, Query, Res, type DynamicModule } from "@nestjs/common";
import { evaluationGate } from "@orbit/runtime-contracts";
import type { ServerResponse } from "node:http";
import { respondWorkflowRun } from "../workflow-runs/workflow-runs.controller.js";
import { EvaluationRepository } from "./evaluation-repository.js";
import { EvaluationTargets } from "./evaluation-targets.js";
import { EvaluationsService } from "./evaluations.service.js";

@Controller("/api/evaluations")
class EvaluationsController {
  constructor(@Inject(EvaluationsService) private readonly evaluations: EvaluationsService) {}

  @Get() list(@Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => this.evaluations.list());
  }

  @Get("history") history(@Query("before") before: string | undefined, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => this.evaluations.history(before));
  }

  @Get(":id") get(@Param("id") id: string, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => this.evaluations.get(id));
  }

  @Get(":id/gate") gate(@Param("id") id: string, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => {
      const report = this.evaluations.get(id);
      return { id, gate: evaluationGate(report), completed: report.completed, total: report.total };
    });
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
    return { module: EvaluationsModule, imports, controllers: [EvaluationsController],
      providers: [EvaluationsService, EvaluationRepository, EvaluationTargets], exports: [EvaluationsService] };
  }
}
