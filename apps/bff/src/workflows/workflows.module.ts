import { WorkflowRegressionRepository } from "./workflow-regression.repository.js";
import { OrganizationModelConnectionsRepository } from "../models/organization-model-connections.repository.js";
import { Module, type DynamicModule } from "@nestjs/common";
import type { WorkflowStageECapabilityRegistry } from "@orbit/workflow-core";
import type { WorkflowDatabaseOptions } from "../storage/workflow-database.js";
import { WorkflowTemplatesController } from "./workflow-templates.controller.js";
import { WorkflowsController } from "./workflows.controller.js";
import { WorkflowsService } from "./workflows.service.js";
import { SqliteWorkflowsRepository } from "./sqlite-workflows.repository.js";
import { OrganizationAuthorizationModule } from "../identity/organization-authorization.module.js";
import { WORKFLOWS_REPOSITORY } from "./workflows.repository.js";
import {
  resolveWorkflowStageECapabilities,
  WORKFLOW_STAGE_E_CAPABILITY_REGISTRY,
} from "./workflow-stage-e-capabilities.js";

export type WorkflowsModuleOptions = WorkflowDatabaseOptions & {
  workflowStageECapabilities?: Partial<WorkflowStageECapabilityRegistry>;
};

/** 独立 Workflow 领域模块，封装 SQLite、repository、service 和薄 controller。 */
@Module({})
export class WorkflowsModule {
  static register(
    options: WorkflowsModuleOptions,
    database: DynamicModule,
    agentVersions: DynamicModule,
  ): DynamicModule {
    return {
      module: WorkflowsModule,
      imports: [database, agentVersions, OrganizationAuthorizationModule.register(database)],
      controllers: [WorkflowsController, WorkflowTemplatesController],
      providers: [
        OrganizationModelConnectionsRepository,
        {
          provide: WORKFLOW_STAGE_E_CAPABILITY_REGISTRY,
          useValue: resolveWorkflowStageECapabilities(options.workflowStageECapabilities),
        },
        { provide: WORKFLOWS_REPOSITORY, useClass: SqliteWorkflowsRepository },
        WorkflowRegressionRepository,
        WorkflowsService,
      ],
      exports: [WorkflowsService, WORKFLOWS_REPOSITORY, WorkflowRegressionRepository],
    };
  }
}
