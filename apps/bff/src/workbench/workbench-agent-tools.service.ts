import { Inject, Injectable } from "@nestjs/common";
import { normalizeAgentConfiguration } from "@orbit/workflow-core";
import type { WorkbenchToolCall, WorkbenchResource } from "@orbit/runtime-contracts";
import { AgentProfileService } from "../agents/agent-profile.service.js";
import { AgentVersionService } from "../agents/agent-version.service.js";
import { AgentWorkbenchService } from "../agents/agent-workbench.service.js";
import { WorkflowRunsService } from "../workflow-runs/workflow-runs.service.js";
import { AgentProxyService } from "../runtime-connection/agent-proxy.service.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 产品工具只适配领域服务，不写数据库或调用模型。 */
@Injectable()
export class WorkbenchAgentTools {
  constructor(
    @Inject(AgentProfileService) private readonly agents: AgentProfileService,
    @Inject(AgentVersionService) private readonly versions: AgentVersionService,
    @Inject(AgentWorkbenchService) private readonly tests: AgentWorkbenchService,
    @Inject(WorkflowRunsService) private readonly runs: WorkflowRunsService,
    @Inject(AgentProxyService) private readonly runtime: AgentProxyService,
  ) {}
  /** 稳定预留 ID 由操作日志生成，模型不能覆盖；运行只允许查询当前主会话关联的产物。 */
  async execute(call: WorkbenchToolCall, reservedId: string, linked: WorkbenchResource[], signal?: AbortSignal) {
    const args = call.arguments;
    if (call.tool === "test_model_connection") {
      const catalog = await this.runtime.proxyJson({ method: "GET", pathname: "/model-connections", signal });
      const body = catalog.body as { connections?: Array<{ id: string; reference: string }> };
      const connection = body.connections?.find(item => item.reference === args.reference);
      if (!catalog.ok || !connection) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "模型连接不存在，请从目录选择当前引用。", 404);
      signal?.throwIfAborted();
      const tested = await this.runtime.proxyJson({ method: "POST", pathname: `/model-connections/${encodeURIComponent(connection.id)}/test`, body: { reference: connection.reference }, signal });
      const result = tested.body as { ok?: boolean; durationMs?: number };
      if (!tested.ok || tested.status >= 400 || result.ok !== true) throw new WorkbenchError("WORKBENCH_MODEL_TEST_FAILED", "模型连接测试未通过，请在模型配置中检查连接。", 400);
      return { data: { reference: connection.reference, passed: true, durationMs: result.durationMs }, resources: [] };
    }
    if (call.tool === "list_models") {
      const response = await this.runtime.proxyJson({ method: "GET", pathname: "/model-connections", signal });
      const catalog = response.body as { connections?: Array<{ reference: string; name: string }>; configuredModels?: string[]; defaultModel?: string };
      if (!response.ok || response.status >= 400 || !Array.isArray(catalog?.connections) || !Array.isArray(catalog.configuredModels)) throw new WorkbenchError("WORKBENCH_UNAVAILABLE", "无法读取模型目录。", 503);
      return { data: { models: [...catalog.connections.map(({ reference, name }) => ({ reference, name })), ...catalog.configuredModels.map(reference => ({ reference, name: reference }))].slice(0, 50), defaultModel: catalog.defaultModel }, resources: [] };
    }
    if (call.tool === "list_agents") {
      const search = String(args.search ?? "").trim().toLocaleLowerCase();
      const rows = (await this.agents.listAgents()).filter(agent => !search || `${agent.name} ${agent.description}`.toLocaleLowerCase().includes(search));
      return { data: { agents: rows.slice(0, 20).map(({ id, revision, name, description }) => ({ id, revision, name, description })), total: rows.length }, resources: [] };
    }
    if (call.tool === "get_agent_version") {
      const version = this.versions.get(String(args.versionId));
      return { data: { version: { id: version.id, agentProfileId: version.agentProfileId, version: version.version, name: version.name, description: version.description, modelId: version.modelId, outputSchema: version.outputSchema, contentHash: version.contentHash } }, resources: [] };
    }
    if (call.tool === "get_run") {
      if (!linked.some(resource => resource.type === "run" && resource.id === args.runId)) throw new WorkbenchError("WORKBENCH_FORBIDDEN", "运行不属于当前主会话。", 403);
      const run = await this.runs.get(String(args.runId));
      const { id, status, output, error, nodeRuns } = run;
      const serialized = JSON.stringify(output);
      return { data: { run: { id, status, error, ...(serialized && serialized.length > 12000 ? { outputPreview: serialized.slice(0, 12000), outputTruncated: true } : { output }), nodes: Object.values(nodeRuns).map(node => ({ nodeId: node.nodeId, status: node.status, error: node.error })) } }, resources: [] };
    }
    if ((call.tool === "create_agent" || call.tool === "test_agent" || call.tool === "update_agent" && !linked.some(resource => resource.type === "agent" && resource.id === args.agentId)) && linked.length >= 100) throw new WorkbenchError("WORKBENCH_LIMIT", "主会话产物引用达到上限，请开始新会话。", 429);
    if (call.tool === "create_agent") {
      await this.model(String(args.modelId));
      const saved = await this.agents.createAgent({ ...args, configuration: { modelId: args.modelId } }, reservedId);
      return { data: { agent: saved }, resources: [{ type: "agent" as const, id: saved.id, revision: saved.revision }] };
    }
    const current = await this.agents.getAgent(String(args.agentId));
    if (!current) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "Agent 不存在。", 404);
    if (call.tool === "get_agent") return { data: { agent: current }, resources: [] };
    if (call.tool === "list_agent_versions") return { data: { versions: this.versions.list(current.id).slice(-20) }, resources: [] };
    if (args.revision !== current.revision) throw new WorkbenchError("WORKBENCH_CONFLICT", "Agent 已更新，请重新读取。", 409);
    if (call.tool === "update_agent") {
      const patch = args.patch as Record<string, unknown>;
      const { modelId, ...fields } = patch;
      if (modelId !== undefined) await this.model(String(modelId));
      const saved = await this.agents.updateAgent(current.id, { ...fields, revision: current.revision, ...(modelId === undefined ? {} : { configuration: { ...normalizeAgentConfiguration(current.configuration), modelId } }) });
      if (!saved) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "Agent 已不存在。", 404);
      return { data: { agent: saved }, resources: [{ type: "agent" as const, id: saved.id, revision: saved.revision }] };
    }
    if (call.tool !== "test_agent") throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "未知 Agent 产品操作。");
    const tested = await this.tests.test(current.id, { inputs: args.inputs as Record<string, unknown>, revision: current.revision });
    return { data: { runId: tested.run.id, status: tested.run.status, configuration: tested.configuration }, resources: [{ type: "run" as const, id: tested.run.id }] };
  }
  private async model(modelId: string) {
    const response = await this.runtime.proxyJson({ method: "GET", pathname: "/model-connections" });
    const catalog = response.body as { connections?: Array<{ reference: string }>; configuredModels?: string[]; defaultModel?: string };
    if (!response.ok || response.status >= 400 || !Array.isArray(catalog?.connections) || !Array.isArray(catalog.configuredModels)) throw new WorkbenchError("WORKBENCH_UNAVAILABLE", "无法核对模型目录。", 503);
    if (![...catalog.connections.map(item => item.reference), ...catalog.configuredModels, catalog.defaultModel].includes(modelId)) throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "运行模型不在当前目录中。");
  }
}
