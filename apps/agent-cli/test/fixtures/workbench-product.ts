import { AgentSpaceAccess } from "../../../bff/src/agent-spaces/agent-space-access.js";
import { AgentSpaceFiles } from "../../../bff/src/agent-spaces/agent-space-files.js";
import { AgentSpaceRuns } from "../../../bff/src/agent-spaces/agent-space-runs.js";
import { SqliteAgentVersionRepository } from "../../../bff/src/agents/sqlite-agent-version.repository.js";
import { WorkbenchSpaceTools } from "../../../bff/src/workbench/workbench-space-tools.service.js";
import { WorkbenchWorkspaceTools } from "../../../bff/src/workbench/workbench-workspace-tools.service.js";
import { SettingsService } from "../../../bff/src/workspace/settings.service.js";
import { ProfileService } from "../../../bff/src/workspace/profile.service.js";
import { WorkbenchFiles } from "../../../bff/src/workbench/workbench-files.service.js";
import { WorkbenchSkillTools } from "../../../bff/src/workbench/workbench-skill-tools.service.js";
import { WorkbenchAttachments } from "../../../bff/src/workbench/workbench-attachments.service.js";
import { SkillValidatorService } from "../../../bff/src/skills/skill-validator.service.js";
import { WorkbenchRepository } from "../../../bff/src/workbench/workbench.repository.js";
import { WorkbenchStateService } from "../../../bff/src/workbench/workbench-state.service.js";
import { WorkbenchGrants } from "../../../bff/src/workbench/workbench-grants.service.js";
import { WorkbenchDesignRunner } from "../../../bff/src/workbench/workbench-design-runner.service.js";
import { WorkbenchTaskTools } from "../../../bff/src/workbench/workbench-task-tools.service.js";
import { WorkbenchWorkflowTools } from "../../../bff/src/workbench/workbench-workflow-tools.service.js";
import { createWorkbenchToolRegistry } from "../../../bff/src/workbench/workbench.module.js";
import { WorkbenchModelTools } from "../../../bff/src/workbench/workbench-model-tools.service.js";
import { WorkbenchAgentTools } from "../../../bff/src/workbench/workbench-agent-tools.service.js";
import { WorkbenchOperations } from "../../../bff/src/workbench/workbench-operations.service.js";
import { createBuilderProductRuntime } from "./builder-product-runtime.js";

/** 主任务边界、真实产品仓库和 Mastra/SDK 共同运行，仅供应商 HTTP 使用本地夹具。 */
export async function createWorkbenchProduct() {
  const qa = await createBuilderProductRuntime();
  const repository = new WorkbenchRepository(qa.database), state = new WorkbenchStateService(repository), grants = new WorkbenchGrants("workbench-product-service-token-0123456789");
  const runner = new WorkbenchDesignRunner(qa.builder, state), tasks = new WorkbenchTaskTools(qa.builder, state, qa.agents, runner);
  const attachments = new WorkbenchAttachments(qa.store, state, new SkillValidatorService(), qa.workflows);
  const workflowTools = new WorkbenchWorkflowTools(qa.builder, qa.workflow, state, runner, qa.workflows, qa.runs, qa.versions, attachments, qa.workbench);
  const skillTools = new WorkbenchSkillTools(qa.skills, attachments, qa.agents, state);
  const models = new WorkbenchModelTools(qa.proxy), tools = new WorkbenchAgentTools(qa.agents, qa.versions, qa.workbench, qa.runs, models);
  const access = new AgentSpaceAccess(qa.database);
  const spaceRuns = new AgentSpaceRuns(qa.database, new SqliteAgentVersionRepository(qa.database), access, new AgentSpaceFiles(qa.database, access), qa.proxy);
  const registry = createWorkbenchToolRegistry(tools, tasks, workflowTools, skillTools, models, new WorkbenchSpaceTools(repository, spaceRuns), new WorkbenchFiles(qa.database, repository), new WorkbenchWorkspaceTools(new ProfileService(qa.store), new SettingsService(qa.store)));
  const operations = new WorkbenchOperations(repository, state, grants, registry);
  const session = state.create({ modelId: "qa" }); let index = 0;
  function begin(message: string) { const turnId = `turn${++index}`; state.begin(session.id, { turnId, revision: state.get(session.id).revision, message }); const scope = grants.open(session.id, turnId); scope.grant.mainProgress = { generation: { calls: 1, completedCalls: 0, knownUsageCalls: 0 }, summary: { calls: 0, completedCalls: 0, knownUsageCalls: 0 }, reservedTokens: 5000, contextWindowTokens: 16000 }; return { ...scope, turnId }; }
  return { ...qa, attachments, repository, state, grants, session, begin, operations, call: (token: string, tool: string, args: Record<string, unknown>) => operations.call(token, "Bearer workbench-product-service-token-0123456789", { operationId: crypto.randomUUID(), tool, arguments: args }) };
}
