import { Body, Controller, Get, Inject, Param, Post, Put, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { respondWorkflowRun } from "../workflow-runs/workflow-runs.controller.js";
import { EvaluationRegressionSets } from "./evaluation-regression-sets.service.js";

@Controller("/api/evaluations/regression-sets")
export class EvaluationRegressionSetsController {
  constructor(@Inject(EvaluationRegressionSets) private readonly sets: EvaluationRegressionSets) {}

  @Get() list(@Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => this.sets.list());
  }

  @Get("versions") versions(@Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => this.sets.versions());
  }

  @Get("versions/:id") version(@Param("id") id: string, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => this.sets.version(id));
  }

  @Get(":id") get(@Param("id") id: string, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => this.sets.get(id));
  }

  @Post() create(@Body() body: unknown, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 201, async () => this.sets.create(body));
  }

  @Post(":id/cases") add(@Param("id") id: string, @Body() body: unknown, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => this.sets.add(id, body));
  }

  @Put(":id/cases/:entry") edit(@Param("id") id: string, @Param("entry") entry: string, @Body() body: unknown, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 200, async () => this.sets.edit(id, entry, body));
  }

  @Post(":id/versions") publish(@Param("id") id: string, @Body() body: unknown, @Res() response: ServerResponse) {
    return respondWorkflowRun(response, 201, async () => this.sets.publish(id, body));
  }
}
