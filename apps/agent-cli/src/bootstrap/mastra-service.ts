import { Agent } from "@mastra/core/agent";
import { resolveMastraModel } from "../mastra/models/model-resolver.js";
import { AgentSpaceExecutionService } from "../services/agent-space/agent-space-execution.js";
import { CsvSandbox } from "../services/agent-space/csv-sandbox.js";
import { createRuntimeGateway, type RuntimeGateway } from "@orbit/runtime-contracts";
import type { AgentVersion } from "@orbit/workflow-core";
import type { AgentAppRuntimeDeps } from "./app-runtime.js";
import { ModelCatalog } from "../mastra/models/model-catalog.js";
import type { AgentHost } from "../host/agent-host.js";
import {
  MASTRA_AGENT_ADAPTER_VERSION,
  MastraAgentRuntimeAdapter,
  MastraWorkflowRuntimeAdapter,
} from "../mastra/adapters/index.js";
import { MastraAgentDefinitionRegistry } from "../mastra/agents/definition-registry.js";
import { OrbitMastraAgentExecutionResolver } from "../mastra/agents/execution-resolver.js";
import { getOrCreateMastraRuntime } from "../mastra/instance/factory.js";
import { MastraMemoryRuntimeAdapter } from "../mastra/memory/memory-runtime-adapter.js";
import { MastraWorkflowRunRepository } from "../mastra/storage/workflow-run-repository.js";
import { MastraToolExecutionAdapter } from "../mastra/tools/tool-execution-adapter.js";
import { MASTRA_WORKFLOW_ADAPTER_VERSION, MastraWorkflowCompilerAdapter } from "../mastra/workflows/compiler-adapter.js";
import { MastraWorkflowAgentExecutor } from "../mastra/workflows/agent-executor.js";
import { MastraWorkflowAgentNodeExecutor } from "../mastra/workflows/agent-node-executor.js";
import { OrbitMastraWorkflowAgentResolver } from "../mastra/workflows/agent-step-resolver.js";
import { MastraWorkflowToolExecutor } from "../mastra/workflows/tool-executor.js";
import { WorkflowArchive } from "../mastra/workflows/workflow-archive.js";
import { AgentService } from "../service-api/index.js";
import { resolveBoundSkills, toPromptSkillBlocks } from "../skills/loader.js";
import { ToolServiceExecutionPort } from "../tools/tool-execution-port.js";
import { createBuiltinWorkflowExecutorRegistry } from "../workflows/executors/index.js";
import { createOrganizationModelResolver } from "./organization-models.js";
import type { MastraWorkflowAgentResolver } from "../mastra/workflows/agent-executor.js";
import type { OrganizationTextGenerator } from "../mastra/models/organization-model-resolver.js";
import { SessionAccessClient } from "../services/session-access-client.js";
import { OrganizationChatService } from "../services/organization-chat-service.js";
import { resolveAgentServiceToken } from "@orbit/service-auth";

const MASTRA_RUNTIME_VERSION = "1.52.1";

/** 为生产宿主装配唯一 Mastra RuntimeGateway。 */
export async function createMastraAgentService(
  deps: Pick<AgentAppRuntimeDeps, "toolService" | "modelPolicyService" | "model" | "promptSource">,
  host: AgentHost,
  options: { localSpace?: boolean; localWorkflowSchedules?: boolean; organizationModels?: MastraWorkflowAgentResolver & Partial<OrganizationTextGenerator>; recoverOrganizationWorkflows?: boolean; recoverLocalWorkflows?: boolean; resumeInterruptedLocalWorkflows?: boolean; leasedArchiveServer?: string } = {},
): Promise<AgentService> {
  const organizationModels = options.organizationModels ?? createOrganizationModelResolver();
  const modelCatalog = new ModelCatalog();
  const shared = await getOrCreateMastraRuntime({ localWorkflowSchedules: options.localWorkflowSchedules });
  const memory = new MastraMemoryRuntimeAdapter(shared.memory);
  const chatAccess = process.env.AGENT_SAAS_CHAT_ACCESS ?? "disabled";
  if (chatAccess !== "disabled" && chatAccess !== "restricted") throw new Error("AGENT_SAAS_CHAT_ACCESS must be disabled or restricted");
  let organizationChat: OrganizationChatService | undefined;
  if (chatAccess === "restricted") {
    const token = resolveAgentServiceToken(); const baseURL = process.env.MODEL_CONTROL_BASE_URL;
    if (!token || !baseURL || !organizationModels?.generateText) throw new Error("Organization chat requires organization model and control configuration");
    organizationChat = new OrganizationChatService({ memory, access: new SessionAccessClient(baseURL, token), models: { generateText: (input) => organizationModels.generateText!(input) } });
  }
  let agentSpace: AgentSpaceExecutionService | undefined;
  const image = process.env.ORBIT_AGENT_SPACE_IMAGE_ID;
  if (image || organizationModels?.generateText) {
    const localModels: OrganizationTextGenerator | undefined = image && options.localSpace ? {
      async generateText(input) {
        const { model, providerOptions } = await resolveMastraModel(input.reference, modelCatalog);
        const agent = new Agent({ id: input.runId, name: "Workspace CSV", instructions: input.instructions ?? "", model, tools: {}, maxRetries: 0 });
        const response = await agent.generate(input.messages.map(message => message.content).join("\n"), { abortSignal: input.signal, maxSteps: 1, providerOptions, modelSettings: { maxOutputTokens: 512, maxRetries: 0 } });
        return { text: response.text };
      },
    } : undefined;
    if (!localModels && !organizationModels?.generateText) throw new Error("Agent space requires organization model runtime");
    agentSpace = new AgentSpaceExecutionService(organizationModels?.generateText ? { generateText: input => organizationModels.generateText!(input) } : undefined,
      image ? new CsvSandbox(image, process.env.ORBIT_AGENT_SPACE_OCI_RUNTIME ?? "runsc", shared.paths.root) : undefined, localModels);
    await agentSpace.recover();
  }
  const productTools = new ToolServiceExecutionPort(deps.toolService, memory);
  const runs = new MastraWorkflowRunRepository();
  const archiveServer = options.leasedArchiveServer ?? process.env.ORBIT_WORKFLOW_ARCHIVE_MCP_SERVER?.trim();
  const workflowArchive = options.recoverLocalWorkflows || archiveServer
    ? new WorkflowArchive(productTools, runs, options.recoverLocalWorkflows === true, archiveServer) : undefined;
  const tools = new MastraToolExecutionAdapter(productTools, { workflowArchive, workflowWrites: options.recoverLocalWorkflows ? runs : undefined });
  const agentRegistry = new MastraAgentDefinitionRegistry({ mastra: shared.mastra, maxIdleAgents: 32 });
  const agentResolver = new OrbitMastraAgentExecutionResolver({
    registry: agentRegistry,
    modelCatalog,
    modelPolicyService: deps.modelPolicyService,
    defaultModel: deps.model,
    promptSource: deps.promptSource,
    memory: shared.memory,
    resolveTools: (command) => tools.resolveForAgent(command),
    resolveSkillInstructions: async (command) => {
      const session = await host.getSession(command.sessionId);
      if (!session?.agent) return [];
      const resolved = resolveBoundSkills(session.agent);
      if (!resolved.ok) throw new Error("agent skill binding could not be loaded");
      return toPromptSkillBlocks(resolved.skills, { sessionId: command.sessionId });
    },
  });
  const agent = new MastraAgentRuntimeAdapter({ resolver: agentResolver });
  const workflowExecutors = createBuiltinWorkflowExecutorRegistry()
    .register(new MastraWorkflowAgentExecutor(new OrbitMastraWorkflowAgentResolver({
      registry: agentRegistry,
      modelCatalog,
      modelPolicyService: deps.modelPolicyService,
      organizationModels,
    })))
    .register(new MastraWorkflowAgentNodeExecutor({
      runtime: agent,
      resolveVersion: (agentProfileId, agentVersionId, context) => {
        const versions = Array.isArray(context.requestContext?.__workflowAgentVersions)
          ? context.requestContext.__workflowAgentVersions as AgentVersion[]
          : [];
        return versions.find((version) => version.agentProfileId === agentProfileId && version.id === agentVersionId);
      },
    }))
    .register(new MastraWorkflowToolExecutor(tools));
  const workflow = new MastraWorkflowRuntimeAdapter({
    runs,
    langfuse: shared.langfuse,
    workflowArchive,
    tenantModelsEnabled: !!organizationModels,
    localRecovery: options.recoverLocalWorkflows,
    compiler: new MastraWorkflowCompilerAdapter({
      mastra: shared.mastra,
      executors: workflowExecutors,
    }),
  });
  if (options.recoverOrganizationWorkflows) await workflow.recoverInterruptedRuns();
  if (options.recoverLocalWorkflows) await workflow.recoverInterruptedRuns("local", options.resumeInterruptedLocalWorkflows);
  const gateway: RuntimeGateway = createRuntimeGateway({ agent, workflow, tools, memory });
  return new AgentService(deps, host, {
    organizationChat,
    agentSpace,
    runtimeGateway: gateway,
    runtimeInfo: async () => ({
      mode: "mastra-only",
      runtimeVersion: MASTRA_RUNTIME_VERSION,
      backends: {
        agent: {
          backend: "mastra",
          adapterVersion: MASTRA_AGENT_ADAPTER_VERSION,
          capabilities: await gateway.agent.capabilities(),
        },
        workflow: {
          backend: "mastra",
          adapterVersion: MASTRA_WORKFLOW_ADAPTER_VERSION,
          capabilities: await gateway.workflow.capabilities(),
        },
      },
    }),
  });
}
