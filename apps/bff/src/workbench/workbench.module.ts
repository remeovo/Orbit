import { WorkbenchAttachments } from "./workbench-attachments.service.js";
import { WorkbenchAttachmentsController } from "./workbench-attachments.controller.js";
import { WorkbenchSkillTools } from "./workbench-skill-tools.service.js";
import { WorkbenchWorkflowTools } from "./workbench-workflow-tools.service.js";
import { WorkbenchDesignRunner } from "./workbench-design-runner.service.js";
import { resolveAgentServiceToken, type AgentServiceAuthOptions } from "@orbit/service-auth";
import { WorkbenchTaskTools } from "./workbench-task-tools.service.js";
import { WorkbenchExecution } from "./workbench-execution.service.js";
import { WorkbenchOperations } from "./workbench-operations.service.js";
import { WorkbenchAgentTools } from "./workbench-agent-tools.service.js";
import { WorkbenchGrants } from "./workbench-grants.service.js";
import { WorkbenchInternalController } from "./workbench-internal.controller.js";
import { Module, type DynamicModule } from "@nestjs/common";
import { WorkbenchController } from "./workbench.controller.js";
import { WorkbenchService } from "./workbench.service.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import { WorkbenchRepository } from "./workbench.repository.js";

/** 主会话和各领域工具的装配边界。 */
@Module({})
export class WorkbenchModule {
  static register(database: DynamicModule, runtime: DynamicModule, agents: DynamicModule, runs: DynamicModule, builder: DynamicModule, workflows: DynamicModule, skills: DynamicModule, store: DynamicModule, auth: AgentServiceAuthOptions): DynamicModule {
    return {
      module: WorkbenchModule,
      imports: [database, runtime, agents, runs, builder, workflows, skills, store],
      controllers: [WorkbenchController, WorkbenchInternalController, WorkbenchAttachmentsController],
      providers: [
        WorkbenchService, WorkbenchStateService, WorkbenchRepository, WorkbenchExecution, WorkbenchOperations,
        WorkbenchAgentTools, WorkbenchTaskTools, WorkbenchWorkflowTools, WorkbenchDesignRunner,
        WorkbenchAttachments, WorkbenchSkillTools,
        { provide: WorkbenchGrants, useValue: new WorkbenchGrants(resolveAgentServiceToken(auth)) },
      ],
      exports: [WorkbenchStateService],
    };
  }
}
