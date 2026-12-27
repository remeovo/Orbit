import { EvaluationsModule } from "./evaluations/evaluations.module.js";
import { SearchModule } from "./search/search.module.js";
import type { OrganizationWorkbenchSession } from "./workbench/personal-workbench.service.js";
import { PersonalWorkbenchModule } from "./workbench/personal-workbench.module.js";
import { LocalSpaceConversationsModule } from "./agent-spaces/local-space-conversations.module.js";
import { AgentSpacesModule } from "./agent-spaces/agent-spaces.module.js";
import { OrganizationAgentSpacesModule } from "./agent-spaces/organization-agent-spaces.module.js";
import type { OrganizationSpaceMembership } from "./agent-spaces/organization-agent-spaces.service.js";
import { WorkbenchModule } from "./workbench/workbench.module.js";
import { AgentBuilderModule } from "./agent-builder/agent-builder.module.js";
import { Module } from "@nestjs/common";
import type { AgentProxyOptions } from "./runtime-connection/agent-proxy.service.js";
import { AgentsModule } from "./agents/agents.module.js";
import { AgentVersionStorageModule } from "./agents/agent-version-storage.module.js";
import type { LocalStoreOptions } from "./storage/local-store.service.js";
import { RuntimeModule } from "./runtime-connection/runtime.module.js";
import { SessionsModule } from "./sessions/sessions.module.js";
import type { SkillRegistryOptions } from "./skills/skill-registry.service.js";
import { SkillsModule } from "./skills/skills.module.js";
import { LocalStoreModule } from "./storage/local-store.module.js";
import { ProductDatabaseModule } from "./storage/product-database.module.js";
import { WorkflowsModule, type WorkflowsModuleOptions } from "./workflows/workflows.module.js";
import { WorkflowRunsModule } from "./workflow-runs/workflow-runs.module.js";
import { WorkspaceModule } from "./workspace/workspace.module.js";
import { ModelsModule } from "./models/models.module.js";
import { IdentityModule } from "./identity/identity.module.js";
import type { OrganizationModelCredentials } from "./models/organization-model-connections.service.js";
import { OrganizationModelConnectionsModule } from "./models/organization-model-connections.module.js";
import { OrganizationSkillsModule } from "./skills/organization-skills.module.js";
import { OrganizationSessionsModule } from "./sessions/organization-sessions.module.js";

/** BFF 进程启动配置，各领域仅接收自己需要的配置和共享资源。 */
export type AppModuleOptions = AgentProxyOptions & LocalStoreOptions & SkillRegistryOptions & WorkflowsModuleOptions & { personalAccessEnabled?: boolean; modelCredentials?: OrganizationModelCredentials; organizationChatEnabled?: boolean; organizationSkillsEnabled?: boolean; organizationSpaceMembership?: OrganizationSpaceMembership; organizationSpaceCsvEnabled?: boolean; organizationSpaceWorkflowsEnabled?: boolean; organizationWorkbenchSession?: OrganizationWorkbenchSession; workflowWorkerArchiveToolId?: string; workflowWorkerEnabled?: boolean };

/** 只装配业务模块和共享资源，不注册业务 controller 或 service。 */
@Module({})
export class AppModule {
  static register(options: AppModuleOptions) {
    const store = LocalStoreModule.register(options);
    const database = ProductDatabaseModule.register(options);
    const versions = AgentVersionStorageModule.register(database);
    const runtime = RuntimeModule.register(options);
    const skills = SkillsModule.register(options, store);
    const organizationSkills = OrganizationSkillsModule.register(database, options.organizationSkillsEnabled === true);
    const workflows = WorkflowsModule.register(options, database, versions);
    const runs = WorkflowRunsModule.register({ runtime, database, versions, workflows, reconcileSpaceRuns: options.organizationSpaceWorkflowsEnabled, localMode: !options.requireTenantContext, workflowWorkerArchiveToolId: options.workflowWorkerArchiveToolId, workflowWorkerEnabled: options.workflowWorkerEnabled });
    const agents = AgentsModule.register({ store, database, versions, skills, runs, runtime });
    const spaces = AgentSpacesModule.register(database, versions, runtime);
    const organizationSpaces = options.requireTenantContext && options.organizationSpaceMembership
      ? OrganizationAgentSpacesModule.register(database, spaces, options.organizationSpaceMembership,
        { csv: Boolean(options.organizationSpaceCsvEnabled), workflows: Boolean(options.organizationSpaceWorkflowsEnabled) })
      : undefined;
    const models = OrganizationModelConnectionsModule.register(database, options.modelCredentials);
    const builder = AgentBuilderModule.register([store, agents, skills, runtime, workflows, runs]);
    const workspace = WorkspaceModule.register(store);
    const sessions = SessionsModule.register(runtime);
    const workbench = options.requireTenantContext ? undefined : WorkbenchModule.register(database, runtime, agents, runs, builder, workflows, skills, store, spaces, workspace, options);
    return {
      module: AppModule,
      imports: [
        ...(options.requireTenantContext ? [IdentityModule] : []),
        runtime,
        ModelsModule.register(runtime),
        ...(options.requireTenantContext ? [models] : []),
        ...(options.requireTenantContext ? [OrganizationSessionsModule.register({ database, versions, runtime, store, skills: organizationSkills, cleanupEnabled: options.organizationChatEnabled })] : []),
        ...(!options.requireTenantContext || options.personalAccessEnabled || options.organizationSpaceMembership ? [spaces] : []),
        ...(organizationSpaces ? [organizationSpaces] : []),
        ...(!options.requireTenantContext ? [LocalSpaceConversationsModule.register(database, runtime)] : []),
        workspace,
        sessions,
        skills,
        workflows,
        runs,
        agents,
        builder,
        ...(options.requireTenantContext && (options.personalAccessEnabled || options.organizationWorkbenchSession)
          ? [PersonalWorkbenchModule.register({ database, spaces, models, runtime, capture: options.organizationWorkbenchSession,
            organizationCsv: Boolean(options.organizationSpaceCsvEnabled),
            ...(organizationSpaces && options.organizationSpaceWorkflowsEnabled ? { workflows: [organizationSpaces, runs] } : {}) })] : []),
        ...(workbench ? [workbench, SearchModule.register([workbench, sessions, agents, workflows]), EvaluationsModule.register([database, agents, workflows, runs])] : []),
      ],
    };
  }
}
