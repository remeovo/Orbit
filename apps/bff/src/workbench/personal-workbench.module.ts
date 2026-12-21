import { Module, type DynamicModule } from "@nestjs/common";
import { PersonalWorkbenchController } from "./personal-workbench.controller.js";
import { ORGANIZATION_WORKBENCH_SESSION, PersonalWorkbench, type OrganizationWorkbenchSession } from "./personal-workbench.service.js";
import { WorkbenchRepository } from "./workbench.repository.js";
import { WorkbenchStateService } from "./workbench-state.service.js";

/** 复用 SaaS 主会话存储和状态机，装配个人与组织的受限运行。 */
@Module({})
export class PersonalWorkbenchModule {
  static register({ database, spaces, models, runtime, capture, organizationCsv, workflows = [] }: {
    database: DynamicModule; spaces: DynamicModule; models: DynamicModule; runtime: DynamicModule;
    capture?: OrganizationWorkbenchSession; organizationCsv: boolean; workflows?: DynamicModule[];
  }): DynamicModule {
    return { module: PersonalWorkbenchModule, imports: [database, spaces, models, runtime, ...workflows],
      controllers: [PersonalWorkbenchController], providers: [PersonalWorkbench, WorkbenchRepository, WorkbenchStateService,
        { provide: ORGANIZATION_WORKBENCH_SESSION, useValue: { capture, csv: organizationCsv } }], exports: [PersonalWorkbench] };
  }
}
