import { Module, type DynamicModule } from "@nestjs/common";
import { AgentSpaceStorageModule } from "./agent-space-storage.module.js";
import { AgentSpaceRuns } from "./agent-space-runs.js";
import { AgentSpacesController } from "./agent-spaces.controller.js";
import { AgentSpacesService } from "./agent-spaces.service.js";

/** 独立装配个人空间产品模块。 */
@Module({})
export class AgentSpacesModule {
  static register(database: DynamicModule, versions: DynamicModule, runtime: DynamicModule): DynamicModule {
    return {
      module: AgentSpacesModule, imports: [database, versions, runtime, AgentSpaceStorageModule.register(database)],
      controllers: [AgentSpacesController],
      exports: [AgentSpaceStorageModule, AgentSpaceRuns, AgentSpacesService],
      providers: [AgentSpaceRuns, AgentSpacesService],
    };
  }
}
