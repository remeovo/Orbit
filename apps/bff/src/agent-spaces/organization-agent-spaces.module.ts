import { Module, type DynamicModule } from "@nestjs/common";
import { OrganizationAuthorizationModule } from "../identity/organization-authorization.module.js";
import { OrganizationAgentSpaceExecutionController } from "./organization-agent-space-execution.controller.js";
import { OrganizationAgentSpacesController } from "./organization-agent-spaces.controller.js";
import { ORGANIZATION_SPACE_MEMBERSHIP, OrganizationAgentSpacesService, type OrganizationSpaceMembership } from "./organization-agent-spaces.service.js";

/** Organization catalog requires product storage and the verified identity membership lookup. */
@Module({})
export class OrganizationAgentSpacesModule {
  static register(database: DynamicModule, spaces: DynamicModule, membership: OrganizationSpaceMembership, execution: boolean): DynamicModule {
    return { module: OrganizationAgentSpacesModule, imports: [database, spaces, OrganizationAuthorizationModule.register(database)],
      controllers: [OrganizationAgentSpacesController, ...(execution ? [OrganizationAgentSpaceExecutionController] : [])],
      providers: [OrganizationAgentSpacesService, { provide: ORGANIZATION_SPACE_MEMBERSHIP, useValue: membership }] };
  }
}
