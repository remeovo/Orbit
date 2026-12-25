import { WorkbenchWorkspaceTools } from "./workbench-workspace-tools.service.js";
import { WorkbenchFiles } from "./workbench-files.service.js";
import { WorkbenchFilesController } from "./workbench-files.controller.js";
import { WorkbenchSpaceTools } from "./workbench-space-tools.service.js";
import { WORKBENCH_FILE_TOOLS, WORKBENCH_AGENT_TOOLS, WORKBENCH_DESIGN_TASK_TOOLS, WORKBENCH_MODEL_TOOLS, WORKBENCH_PREFERENCE_TOOLS, WORKBENCH_PROFILE_TOOLS, WORKBENCH_SKILL_TOOLS, WORKBENCH_SPACE_TOOLS, WORKBENCH_WORKFLOW_TOOLS, type WorkbenchToolCall, type WorkbenchRunInputFile } from "@orbit/runtime-contracts";
import { WorkbenchModelTools } from "./workbench-model-tools.service.js";
import { WorkbenchToolRegistry } from "./workbench-tool-registry.js";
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

/** 组装已启用模块，工具处理器由 Nest 显式注入。 */
export function createWorkbenchToolRegistry(agent: WorkbenchAgentTools, tasks: WorkbenchTaskTools, workflow: WorkbenchWorkflowTools, skills: WorkbenchSkillTools, models: WorkbenchModelTools, spaces: WorkbenchSpaceTools, files: WorkbenchFiles, workspace: WorkbenchWorkspaceTools) {
  // 保持操作日志中的原附件引用，只有领域服务收到已解析的运行输入。
  const withRunInputs = (call: WorkbenchToolCall, sessionId: string) => {
    const { inputFiles, ...args } = call.arguments;
    if (!inputFiles) return call;
    return { ...call, arguments: { ...args, inputs: files.runInputs(sessionId, inputFiles as WorkbenchRunInputFile[], args.inputs as Record<string, unknown> | undefined) } };
  };
  return new WorkbenchToolRegistry([
    { definitions: WORKBENCH_SPACE_TOOLS, execute: (call, context) => spaces.execute(call, context) },
    { definitions: WORKBENCH_FILE_TOOLS, execute: async (call, { scope }) => {
      const data = files.readText(scope.sessionId, String(call.arguments.fileId), Number(call.arguments.part ?? 1));
      return { data, resources: [] };
    } },
    { definitions: WORKBENCH_SKILL_TOOLS, execute: (call, { scope }) => skills.execute(call, scope) },
    { definitions: WORKBENCH_MODEL_TOOLS, execute: (call, { scope }) => models.execute(call, scope.controller.signal) },
    { definitions: { ...WORKBENCH_PROFILE_TOOLS, ...WORKBENCH_PREFERENCE_TOOLS }, execute: (call, { scope }) => workspace.execute(call, scope.controller.signal) },
    { definitions: WORKBENCH_DESIGN_TASK_TOOLS, execute: (call, { reservedId, scope }) => tasks.execute(call, reservedId, scope) },
    { definitions: WORKBENCH_WORKFLOW_TOOLS, execute: (call, { reservedId, scope }) => workflow.execute(call.tool === "run_workflow" ? withRunInputs(call, scope.sessionId) : call, reservedId, scope) },
    { definitions: WORKBENCH_AGENT_TOOLS, execute: (call, { reservedId, resources, scope }) => agent.execute(call.tool === "test_agent" ? withRunInputs(call, scope.sessionId) : call, reservedId, resources, scope.controller.signal) },
  ]);
}

/** 主会话和各领域工具的装配边界。 */
@Module({})
export class WorkbenchModule {
  static register(database: DynamicModule, runtime: DynamicModule, agents: DynamicModule, runs: DynamicModule, builder: DynamicModule, workflows: DynamicModule, skills: DynamicModule, store: DynamicModule, spaces: DynamicModule, workspace: DynamicModule, auth: AgentServiceAuthOptions): DynamicModule {
    return {
      module: WorkbenchModule,
      imports: [database, runtime, agents, runs, builder, workflows, skills, store, spaces, workspace],
      controllers: [WorkbenchController, WorkbenchInternalController, WorkbenchAttachmentsController, WorkbenchFilesController],
      providers: [
        WorkbenchService, WorkbenchStateService, WorkbenchRepository, WorkbenchExecution, WorkbenchOperations,
        WorkbenchAgentTools, WorkbenchModelTools, WorkbenchTaskTools, WorkbenchWorkflowTools, WorkbenchDesignRunner,
        WorkbenchAttachments, WorkbenchSkillTools, WorkbenchSpaceTools, WorkbenchFiles, WorkbenchWorkspaceTools,
        { provide: WorkbenchGrants, useValue: new WorkbenchGrants(resolveAgentServiceToken(auth)) },
        {
          provide: WorkbenchToolRegistry,
          inject: [WorkbenchAgentTools, WorkbenchTaskTools, WorkbenchWorkflowTools, WorkbenchSkillTools, WorkbenchModelTools, WorkbenchSpaceTools, WorkbenchFiles, WorkbenchWorkspaceTools],
          useFactory: createWorkbenchToolRegistry,
        },
      ],
      exports: [WorkbenchStateService],
    };
  }
}
