import { Module, type DynamicModule } from "@nestjs/common";
import { AgentSpaceAccess } from "./agent-space-access.js";
import { AgentSpaceFiles } from "./agent-space-files.js";
import { SpaceWorkflowData } from "./space-workflow-data.js";

/** 供空间和 Workflow 控制面共用资源校验及文件存储。 */
@Module({ providers: [AgentSpaceAccess, AgentSpaceFiles, SpaceWorkflowData], exports: [AgentSpaceAccess, AgentSpaceFiles, SpaceWorkflowData] })
export class AgentSpaceStorageModule {
  static register(database: DynamicModule): DynamicModule {
    return { module: AgentSpaceStorageModule, imports: [database] };
  }
}
