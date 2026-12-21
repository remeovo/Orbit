import { Module, type DynamicModule } from "@nestjs/common";
import { PersonalWorkbenchController } from "./personal-workbench.controller.js";
import { PersonalWorkbench } from "./personal-workbench.service.js";
import { WorkbenchRepository } from "./workbench.repository.js";
import { WorkbenchStateService } from "./workbench-state.service.js";

/** 复用主会话存储和状态机，只装配个人运行路径。 */
@Module({})
export class PersonalWorkbenchModule {
  static register(database: DynamicModule, spaces: DynamicModule, models: DynamicModule, runtime: DynamicModule): DynamicModule {
    return { module: PersonalWorkbenchModule, imports: [database, spaces, models, runtime],
      controllers: [PersonalWorkbenchController], providers: [PersonalWorkbench, WorkbenchRepository, WorkbenchStateService], exports: [PersonalWorkbench] };
  }
}
