import { WorkbenchAttachments } from "../../src/workbench/workbench-attachments.service.js";
import { WorkbenchSkillTools } from "../../src/workbench/workbench-skill-tools.service.js";
import { SkillStoreService } from "../../src/skills/skill-store.service.js";
import { SkillRegistryService } from "../../src/skills/skill-registry.service.js";
import { SkillInstallerService } from "../../src/skills/skill-installer.service.js";
import { SkillValidatorService } from "../../src/skills/skill-validator.service.js";
import { WorkbenchWorkflowTools } from "../../src/workbench/workbench-workflow-tools.service.js";
import { WorkbenchDesignRunner } from "../../src/workbench/workbench-design-runner.service.js";
import { BuilderWorkflowService } from "../../src/agent-builder/builder-workflow.service.js";
import { WorkflowsService } from "../../src/workflows/workflows.service.js";
import { resolveWorkflowStageECapabilities } from "../../src/workflows/workflow-stage-e-capabilities.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkflowDatabase } from "../../src/storage/workflow-database.js";
import { LocalStoreService } from "../../src/storage/local-store.service.js";
import { AgentProfileRepository } from "../../src/agents/agent-profile.repository.js";
import { AgentProfileService } from "../../src/agents/agent-profile.service.js";
import { AgentVersionService } from "../../src/agents/agent-version.service.js";
import { SqliteAgentVersionRepository } from "../../src/agents/sqlite-agent-version.repository.js";
import { AgentWorkbenchService } from "../../src/agents/agent-workbench.service.js";
import { AgentProxyService } from "../../src/runtime-connection/agent-proxy.service.js";
import { WorkflowRunsService } from "../../src/workflow-runs/workflow-runs.service.js";
import { SqliteWorkflowRunsRepository } from "../../src/workflow-runs/sqlite-workflow-runs.repository.js";
import { SqliteWorkflowsRepository } from "../../src/workflows/sqlite-workflows.repository.js";
import { OrganizationOperationsService } from "../../src/identity/organization-operations.service.js";
import { WorkbenchRepository } from "../../src/workbench/workbench.repository.js";
import { WorkbenchStateService } from "../../src/workbench/workbench-state.service.js";
import { WorkbenchGrants } from "../../src/workbench/workbench-grants.service.js";
import { WorkbenchOperations } from "../../src/workbench/workbench-operations.service.js";
import { AgentBuilderService } from "../../src/agent-builder/agent-builder.service.js";
import { WorkbenchTaskTools } from "../../src/workbench/workbench-task-tools.service.js";
import { WorkbenchAgentTools } from "../../src/workbench/workbench-agent-tools.service.js";

/** 真实本地产品服务与两份 SQLite；只替换 Runtime HTTP 出口。 */
export async function createWorkbenchFixture(fetchImpl?: typeof fetch) {
  const root = await mkdtemp(join(tmpdir(), "orbit-workbench-tools-"));
  const db = new WorkflowDatabase({ workflowDataRoot: root }), store = new LocalStoreService({ filePath: join(root, "business.json") });
  const proxy = new AgentProxyService({ agentBaseUrl: "http://127.0.0.1:9999", fetchImpl: fetchImpl ?? (async () => Response.json({ connections: [], configuredModels: ["qa"], defaultModel: "qa" })) });
  const validator = new SkillValidatorService(), packages = new SkillStoreService(validator, { skillsRoot: join(root, "builtin"), skillDataRoot: join(root, "skills"), remoteRegistryUrl: join(root, "registry.json"), registryServiceUrl: "" });
  const skills = new SkillRegistryService(store, packages, new SkillInstallerService(store, packages, validator));
  const agents = new AgentProfileService(new AgentProfileRepository(store, db), skills);
  const versionRepository = new SqliteAgentVersionRepository(db), versions = new AgentVersionService(agents, versionRepository);
  const runs = new WorkflowRunsService(proxy, new SqliteWorkflowsRepository(db), new SqliteWorkflowRunsRepository(db), versionRepository, db, new OrganizationOperationsService(db));
  const tests = new AgentWorkbenchService(versions, runs, proxy);
  const repository = new WorkbenchRepository(db), state = new WorkbenchStateService(repository);
  const grants = new WorkbenchGrants("service-token-for-test-0123456789abcdef");
  const tools = new WorkbenchAgentTools(agents, versions, tests, runs, proxy);
  const builder = new AgentBuilderService(store, agents, skills, proxy, versions);
  const runner = new WorkbenchDesignRunner(builder, state);
  const workflows = new WorkflowsService(new SqliteWorkflowsRepository(db), db, new OrganizationOperationsService(db), versionRepository, resolveWorkflowStageECapabilities());
  const workflowDesigns = new BuilderWorkflowService(builder, agents, versions, tests, runs, workflows);
  const workflowTools = new WorkbenchWorkflowTools(builder, workflowDesigns, state, runner, workflows, runs, versions);
  const taskTools = new WorkbenchTaskTools(builder, state, agents, runner);
  const attachments = new WorkbenchAttachments(store, state, validator), skillTools = new WorkbenchSkillTools(skills, attachments, agents, state);
  const operations = new WorkbenchOperations(repository, state, grants, tools, taskTools, workflowTools, skillTools);
  return { attachments, skills, skillTools, root, db, store, proxy, agents, versions, runs, tests, repository, state, grants, tools, operations, builder, taskTools, workflowTools, workflows, workflowDesigns,
    close: async () => { db.onModuleDestroy(); store.onModuleDestroy(); await rm(root, { recursive: true, force: true }); } };
}
