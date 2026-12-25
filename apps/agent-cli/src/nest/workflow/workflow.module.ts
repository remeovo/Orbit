import { Module, type DynamicModule } from "@nestjs/common";
import type { Mastra } from "@mastra/core/mastra";
import { WorkflowSchedulesRuntime } from "../../mastra/workflows/workflow-schedules.js";
import { WorkflowSchedulesController } from "./workflow-schedules.controller.js";
import { WorkflowController } from "./workflow.controller.js";

/** 显式接入当前进程的运行依赖。 */
@Module({})
export class WorkflowRuntimeModule {
  static register(runtime: DynamicModule, mastra?: Mastra): DynamicModule {
    return { module: WorkflowRuntimeModule, imports: [runtime],
      controllers: mastra ? [WorkflowController, WorkflowSchedulesController] : [WorkflowController],
      providers: mastra ? [{ provide: WorkflowSchedulesRuntime, useValue: new WorkflowSchedulesRuntime(mastra) }] : [],
    };
  }
}
