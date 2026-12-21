import { OrganizationAgentSpaceFilesController } from "./organization-agent-space-files.controller.js";
import { OrganizationSpaceWorkflowsController } from "./organization-space-workflows.controller.js";
import { OrganizationSpaceWorkflows } from "./organization-space-workflows.service.js";
import { Module, type DynamicModule } from "@nestjs/common";
import { OrganizationAuthorizationModule } from "../identity/organization-authorization.module.js";
import { OrganizationAgentSpaceExecutionController } from "./organization-agent-space-execution.controller.js";
import { OrganizationAgentSpacesController } from "./organization-agent-spaces.controller.js";
import { ORGANIZATION_SPACE_MEMBERSHIP, OrganizationAgentSpacesService, type OrganizationSpaceMembership } from "./organization-agent-spaces.service.js";

/** Organization catalog requires product storage and the verified identity membership lookup. */
@Module({})
export class OrganizationAgentSpacesModule {
  static register(database: DynamicModule, spaces: DynamicModule, membership: OrganizationSpaceMembership, features: { csv: boolean; workflows: boolean }): DynamicModule {
    return { module: OrganizationAgentSpacesModule, imports: [database, spaces, OrganizationAuthorizationModule.register(database)],
      controllers: [OrganizationAgentSpacesController, ...(features.csv || features.workflows ? [OrganizationAgentSpaceFilesController] : []),
        ...(features.csv ? [OrganizationAgentSpaceExecutionController] : []),
        ...(features.workflows ? [OrganizationSpaceWorkflowsController] : [])],
      providers: [OrganizationAgentSpacesService, ...(features.workflows ? [OrganizationSpaceWorkflows] : []), { provide: ORGANIZATION_SPACE_MEMBERSHIP, useValue: membership }],
      exports: features.workflows ? [OrganizationSpaceWorkflows] : [] };
  }
}
