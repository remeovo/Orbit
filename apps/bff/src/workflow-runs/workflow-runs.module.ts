import { WORKFLOW_WORKER_ARCHIVE_TOOL, WORKFLOW_WORKER_ENABLED, WorkflowWorkerQueue } from "./workflow-worker-queue.js";
import { WorkflowRegressionController } from "./workflow-regression.controller.js";
import { WorkflowRegressionService } from "./workflow-regression.service.js";
import { WorkflowSchedulesController } from "./workflow-schedules.controller.js";
import { WorkflowSchedulesService } from "./workflow-schedules.service.js";
import { WorkflowScheduleDispatches } from "./workflow-schedule-dispatches.js";
import { SpaceWorkflowData } from "../agent-spaces/space-workflow-data.js";
import { SpaceWorkflowReconciliation } from "./space-workflow-reconciliation.js";
import { AgentSpaceStorageModule } from "../agent-spaces/agent-space-storage.module.js";
import { OrganizationModelConnectionsRepository } from "../models/organization-model-connections.repository.js";
import { Module, type DynamicModule } from "@nestjs/common";
import { SqliteWorkflowRunsRepository } from "./sqlite-workflow-runs.repository.js";
import { WORKFLOW_RUNS_REPOSITORY } from "./workflow-runs.types.js";
import { WorkflowRunCenterService } from "./workflow-run-center.service.js";
import { WorkflowRunsController } from "./workflow-runs.controller.js";
import { WorkflowRunsService } from "./workflow-runs.service.js";
import { WorkflowApprovalsController } from "./workflow-approvals.controller.js";
import { WorkflowApprovalsService } from "./workflow-approvals.service.js";
import { OrganizationAuthorizationModule } from "../identity/organization-authorization.module.js";

/** 运行控制只消费 Workflow 和 Agent 版本仓库，不重新创建其他领域的存储。 */
@Module({})
export class WorkflowRunsModule {
  static register(options: {
    runtime: DynamicModule;
    database: DynamicModule;
    versions: DynamicModule;
    workflows: DynamicModule;
    reconcileSpaceRuns?: boolean;
    localMode?: boolean;
    workflowWorkerArchiveToolId?: string;
    workflowWorkerEnabled?: boolean;
  }): DynamicModule {
    return {
      module: WorkflowRunsModule,
      imports: [options.runtime, options.database, options.versions, options.workflows, OrganizationAuthorizationModule.register(options.database), AgentSpaceStorageModule.register(options.database)],
      controllers: [WorkflowRunsController, WorkflowApprovalsController, ...(options.localMode ? [WorkflowSchedulesController, WorkflowRegressionController] : [])],
      providers: [
        OrganizationModelConnectionsRepository,
        SqliteWorkflowRunsRepository,
        { provide: WORKFLOW_RUNS_REPOSITORY, useExisting: SqliteWorkflowRunsRepository },
        { provide: WORKFLOW_WORKER_ENABLED, useValue: options.workflowWorkerEnabled === true },
        { provide: WORKFLOW_WORKER_ARCHIVE_TOOL, useValue: options.workflowWorkerArchiveToolId ?? null },
        WorkflowWorkerQueue,
        WorkflowRunsService,
        WorkflowRunCenterService,
        WorkflowApprovalsService,
        ...(options.localMode ? [WorkflowSchedulesService, WorkflowScheduleDispatches, WorkflowRegressionService] : []),
        ...(options.reconcileSpaceRuns ? [{ provide: SpaceWorkflowReconciliation, inject: [SpaceWorkflowData, WorkflowRunsService],
          useFactory: (data: SpaceWorkflowData, runs: WorkflowRunsService) => new SpaceWorkflowReconciliation(data, runs) }] : []),
      ],
      exports: [WorkflowRunsService, WORKFLOW_RUNS_REPOSITORY],
    };
  }
}
