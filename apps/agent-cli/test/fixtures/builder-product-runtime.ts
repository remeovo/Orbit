import { SkillRegistryService } from "../../../bff/src/skills/skill-registry.service.js";
import { SkillStoreService } from "../../../bff/src/skills/skill-store.service.js";
import { SkillInstallerService } from "../../../bff/src/skills/skill-installer.service.js";
import { SkillValidatorService } from "../../../bff/src/skills/skill-validator.service.js";
import type { BuilderWorkflowDesign } from "@orbit/runtime-contracts";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { ConsoleLogger, LogLevel } from "@mastra/core/logger";
import { MastraAgentBuilderAdapter } from "../../src/mastra/builder/agent-builder-adapter.js";
import { ModelCatalog } from "../../src/mastra/models/model-catalog.js";
import { ModelConnectionStore } from "../../src/services/model-connection-store.js";
import { MastraAgentDefinitionRegistry } from "../../src/mastra/agents/definition-registry.js";
import { OrbitMastraAgentExecutionResolver } from "../../src/mastra/agents/execution-resolver.js";
import { MastraAgentRuntimeAdapter } from "../../src/mastra/adapters/agent-runtime-adapter.js";
import { MastraWorkflowRuntimeAdapter } from "../../src/mastra/adapters/workflow-runtime-adapter.js";
import { MastraWorkflowCompilerAdapter } from "../../src/mastra/workflows/compiler-adapter.js";
import { MastraWorkflowAgentNodeExecutor } from "../../src/mastra/workflows/agent-node-executor.js";
import { createBuiltinWorkflowExecutorRegistry } from "../../src/workflows/executors/index.js";
import { startModelProvider } from "./model-provider.js";
import { AgentBuilderService } from "../../../bff/src/agent-builder/agent-builder.service.js";
import { BuilderWorkflowService } from "../../../bff/src/agent-builder/builder-workflow.service.js";
import { AgentProfileService } from "../../../bff/src/agents/agent-profile.service.js";
import { AgentProfileRepository } from "../../../bff/src/agents/agent-profile.repository.js";
import { AgentVersionService } from "../../../bff/src/agents/agent-version.service.js";
import { SqliteAgentVersionRepository } from "../../../bff/src/agents/sqlite-agent-version.repository.js";
import { AgentWorkbenchService } from "../../../bff/src/agents/agent-workbench.service.js";
import { WorkflowRunsService } from "../../../bff/src/workflow-runs/workflow-runs.service.js";
import { SqliteWorkflowRunsRepository } from "../../../bff/src/workflow-runs/sqlite-workflow-runs.repository.js";
import { AgentProxyService } from "../../../bff/src/runtime-connection/agent-proxy.service.js";
import { LocalStoreService } from "../../../bff/src/storage/local-store.service.js";
import { WorkflowDatabase } from "../../../bff/src/storage/workflow-database.js";
import { OrganizationOperationsService } from "../../../bff/src/identity/organization-operations.service.js";
import { WorkflowsService } from "../../../bff/src/workflows/workflows.service.js";
import { SqliteWorkflowsRepository } from "../../../bff/src/workflows/sqlite-workflows.repository.js";

/** 产品服务、SQLite、Mastra 和 SDK 均真实，只有供应商 HTTP 为本地测试端点。 */
export async function createBuilderProductRuntime(options: { design?: BuilderWorkflowDesign; connectionRoot?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), "orbit-builder-product-"));
  const provider = await startModelProvider({ textOnly: !options.design, ...(options.design ? { tool: { name: "update_workflow_design", input: { design: options.design } } } : {}), text: () => '{"text":"Orbit：120 项。"}' });
  const catalog = new ModelCatalog({ connections: new ModelConnectionStore(options.connectionRoot ?? join(root, "models")), env: {}, config: { providers: { fixture: { provider: "openai-compatible", baseUrl: provider.baseUrl } }, models: { qa: { provider: "fixture", modelId: "test-model", supportsTools: true, contextWindowTokens: 32000 } } } });
  const mastra = new Mastra({ storage: new InMemoryStore({ id: randomUUID() }), logger: new ConsoleLogger({ name: "builder-product", level: LogLevel.ERROR }) });
  const policy = { selectModel: async (_role: string, model: string) => ({ model, budgetAction: "allow" as const }), selectFallbackModel: async () => null, finalizeUsage: async () => {} };
  const adapter = new MastraAgentBuilderAdapter({ mastra, catalog, policy });
  const agentRuntime = new MastraAgentRuntimeAdapter({ persistenceEnabled: false, resolver: new OrbitMastraAgentExecutionResolver({ registry: new MastraAgentDefinitionRegistry({ mastra }), modelCatalog: catalog, defaultModel: "qa", modelPolicyService: policy, promptSource: { core: "", tools: [], skills: [], rules: [] }, resolveTools: async () => ({}) }) });
  const database = new WorkflowDatabase({ workflowDatabasePath: join(root, "workflows.sqlite") });
  const store = new LocalStoreService({ filePath: join(root, "business.json") }); const validator = new SkillValidatorService(), packages = new SkillStoreService(validator, { skillsRoot: join(root, "builtin"), skillDataRoot: join(root, "skills"), registryServiceUrl: "", remoteRegistryUrl: join(root, "registry.json") });
  const skills = new SkillRegistryService(store, packages, new SkillInstallerService(store, packages, validator));
  const agents = new AgentProfileService(new AgentProfileRepository(store, database), skills);
  const versionRepository = new SqliteAgentVersionRepository(database), versions = new AgentVersionService(agents, versionRepository);
  // 草稿试跑的版本来自服务端依赖，尚未写入不可变版本仓库。
  const dependencies = new Map<string, import("@orbit/workflow-core").AgentVersion>();
  const execution = new MastraWorkflowAgentNodeExecutor({ runtime: agentRuntime, resolveVersion: (_profile, id) => dependencies.get(id) ?? versionRepository.getById(id) });
  const runtime = new MastraWorkflowRuntimeAdapter({ persistenceEnabled: false, compiler: new MastraWorkflowCompilerAdapter({ mastra, executors: createBuiltinWorkflowExecutorRegistry().register(execution) }) });
  const fetchImpl: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === "/model-connections") return Response.json(catalog.listConnections());
    if (path === "/agent-builder/profile") return Response.json(adapter.profile());
    if (path === "/agent-builder/turn") {
      let cancelled = false;
      return new Response(new ReadableStream({ start(controller) {
        const emit = (event: import("@orbit/runtime-contracts").AgentBuilderEvent) => { if (!cancelled) controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n")); };
        void adapter.turn(JSON.parse(String(init?.body)), emit, init?.signal ?? new AbortController().signal).then(result => emit({ type: "result", result })).catch(error => emit({ type: "error", code: error.code, message: error.message })).finally(() => { if (!cancelled) { cancelled = true; controller.close(); } });
      }, cancel() { cancelled = true; } }));
    }
    if (path === "/workflow-runs" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)); for (const version of body.agent_dependencies ?? []) dependencies.set(version.id, version);
      const run = await runtime.start({ workflow: body.workflow, agentDependencies: body.agent_dependencies, mode: body.mode, inputs: body.inputs, requestContext: { ownerId: "qa" } });
      return Response.json({ ok: true, run });
    }
    if (path.startsWith("/workflow-runs/") && path.endsWith("/cancel") && init?.method === "POST") return Response.json({ ok: true, run: await runtime.cancel({ runId: path.split("/")[2]! }) });
    if (path.startsWith("/workflow-runs/")) return Response.json({ ok: true, run: await runtime.get(path.split("/")[2]!) });
    throw new Error(`Unexpected path ${path}`);
  };
  const proxy = new AgentProxyService({ agentBaseUrl: "http://127.0.0.1:9999", fetchImpl });
  const repository = new SqliteWorkflowsRepository(database), operations = new OrganizationOperationsService(database);
  const runs = new WorkflowRunsService(proxy, repository, new SqliteWorkflowRunsRepository(database), versionRepository, database, operations);
  const workbench = new AgentWorkbenchService(versions, runs, proxy), workflows = new WorkflowsService(repository, database, operations, versionRepository);
  const builder = new AgentBuilderService(store, agents, skills, proxy, versions);
  const workflow = new BuilderWorkflowService(builder, agents, versions, workbench, runs, workflows);
  return { root, skills, fetchImpl, provider, catalog, mastra, runtime, adapter, proxy, store, database, agents, versions, runs, workbench, workflows, builder, workflow,
    close: async () => { await mastra.shutdown(); await provider.close(); store.onModuleDestroy(); database.onModuleDestroy(); await rm(root, { recursive: true, force: true }); } };
}
