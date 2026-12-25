import { Inject, Injectable } from "@nestjs/common";
import { normalizeAgentConfiguration, type WorkflowDraft, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import type { WorkbenchToolCall, WorkbenchResource } from "@orbit/runtime-contracts";
import { AgentProfileService } from "../agents/agent-profile.service.js";
import { AgentVersionNotFoundError, AgentVersionService } from "../agents/agent-version.service.js";
import { AgentWorkbenchService } from "../agents/agent-workbench.service.js";
import { WorkflowRunsService } from "../workflow-runs/workflow-runs.service.js";
import { WorkbenchModelTools } from "./workbench-model-tools.service.js";
import { WorkbenchError } from "./workbench.errors.js";

function summarizeRunNode(run: WorkflowRunSnapshot, definition: WorkflowDraft | null, nodeId: string) {
  const node = Object.hasOwn(run.nodeRuns, nodeId) ? run.nodeRuns[nodeId] : undefined;
  const defined = definition?.nodes.find(node => node.id === nodeId);
  if (!node || (definition && !defined)) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "该运行没有此顶层节点记录。", 404);

  const children = Object.values(run.childRuns ?? {}).filter(child => child.parentNodeId === nodeId);
  const failedChild = children.find(child => child.childRunId === node.error?.details?.childRunId);
  const version = children[0]?.agentVersion;
  // 重试时只在子运行记录一致的情况下归因，或使用失败记录指明的那次执行。
  const agentVersion = failedChild ? failedChild.agentVersion
    : version && children.every(child => child.agentVersion?.id === version.id && child.agentVersion.contentHash === version.contentHash) ? version : undefined;
  const input = JSON.stringify(node.input), output = JSON.stringify(node.output), details = JSON.stringify(node.error?.details);
  return {
    id: run.id, workflowId: run.workflowId, status: run.status, revision: definition?.revision, versionId: run.versionId,
    node: {
      nodeId, label: defined?.label.slice(0, 160), status: node.status, attempt: node.attempt, handledError: node.handledError,
      agentVersion: agentVersion && { id: agentVersion.id, agentProfileId: agentVersion.agentProfileId, version: agentVersion.version, modelId: agentVersion.modelId },
      ...(input && input.length > 2000 ? { inputPreview: input.slice(0, 2000), inputTruncated: true } : { input: node.input }),
      outputRecorded: node.output !== undefined,
      ...(output && output.length > 2000 ? { outputPreview: output.slice(0, 2000), outputTruncated: true } : { output: node.output }),
      ...(node.error ? { error: { code: node.error.code, message: node.error.message.slice(0, 380),
        ...(details && details.length > 1200 ? { detailsPreview: details.slice(0, 1200), detailsTruncated: true } : { details: node.error.details }) } } : {}),
    },
  };
}

/** 产品工具只适配领域服务，不写数据库或调用模型。 */
@Injectable()
export class WorkbenchAgentTools {
  constructor(
    @Inject(AgentProfileService) private readonly agents: AgentProfileService,
    @Inject(AgentVersionService) private readonly versions: AgentVersionService,
    @Inject(AgentWorkbenchService) private readonly tests: AgentWorkbenchService,
    @Inject(WorkflowRunsService) private readonly runs: WorkflowRunsService,
    @Inject(WorkbenchModelTools) private readonly models: WorkbenchModelTools,
  ) {}
  /** 稳定预留 ID 由操作日志生成，模型不能覆盖；运行只允许查询当前主会话关联的产物。 */
  async execute(call: WorkbenchToolCall, reservedId: string, linked: WorkbenchResource[], signal?: AbortSignal) {
    const args = call.arguments;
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
      const run = await this.runs.get(String(args.runId), signal);
      if (typeof args.nodeId === "string") {
        return { data: { run: summarizeRunNode(run, this.runs.definition(run.id), args.nodeId) }, resources: [] };
      }
      const { id, status, output, error, nodeRuns } = run;
      const serialized = JSON.stringify(output);
      return { data: { run: { id, status, error, ...(serialized && serialized.length > 12000 ? { outputPreview: serialized.slice(0, 12000), outputTruncated: true } : { output }), nodes: Object.values(nodeRuns).map(node => ({ nodeId: node.nodeId, status: node.status, error: node.error })) } }, resources: [] };
    }
    if ((call.tool === "create_agent" || call.tool === "test_agent" || call.tool === "update_agent" && !linked.some(resource => resource.type === "agent" && resource.id === args.agentId)) && linked.length >= 100) throw new WorkbenchError("WORKBENCH_LIMIT", "主会话产物引用达到上限，请开始新会话。", 429);
    if (call.tool === "create_agent") {
      await this.models.requireModel(String(args.modelId), signal);
      const saved = await this.agents.createAgent({ ...args, configuration: { modelId: args.modelId } }, reservedId);
      return { data: { agent: saved }, resources: [{ type: "agent" as const, id: saved.id, revision: saved.revision }] };
    }
    const current = await this.agents.getAgent(String(args.agentId));
    if (!current) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "Agent 不存在。", 404);
    if (call.tool === "get_agent") return { data: { agent: current }, resources: [] };
    if (call.tool === "list_agent_versions") return { data: { versions: this.versions.list(current.id).slice(-20) }, resources: [] };
    if (args.revision !== current.revision) throw new WorkbenchError("WORKBENCH_CONFLICT", "Agent 已更新，请重新读取。", 409);
    if (call.tool === "publish_agent_version") {
      if (linked.length >= 100 && !linked.some(resource => resource.type === "agent" && resource.id === current.id)) {
        throw new WorkbenchError("WORKBENCH_LIMIT", "主会话产物引用达到上限，请开始新会话。", 429);
      }
      try {
        const { id, agentProfileId, version, name, contentHash, releaseNotes } = await this.versions.publish(
          current.id, { releaseNotes: args.releaseNotes }, { expectedRevision: current.revision, signal },
        );
        return { data: { version: { id, agentProfileId, version, name, contentHash, releaseNotes } },
          resources: [{ type: "agent" as const, id: current.id, revision: current.revision, versionId: id }] };
      } catch (error) {
        if (error instanceof AgentVersionNotFoundError) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "Agent 不存在。", 404);
        throw error;
      }
    }
    if (call.tool === "update_agent") {
      const patch = args.patch as Record<string, unknown>;
      const { modelId, ...fields } = patch;
      if (modelId !== undefined) await this.models.requireModel(String(modelId), signal);
      const saved = await this.agents.updateAgent(current.id, { ...fields, revision: current.revision, ...(modelId === undefined ? {} : { configuration: { ...normalizeAgentConfiguration(current.configuration), modelId } }) });
      if (!saved) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "Agent 已不存在。", 404);
      return { data: { agent: saved }, resources: [{ type: "agent" as const, id: saved.id, revision: saved.revision }] };
    }
    if (call.tool !== "test_agent") throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "未知 Agent 产品操作。");
    const tested = await this.tests.test(current.id, { inputs: args.inputs as Record<string, unknown>, revision: current.revision });
    return { data: { runId: tested.run.id, status: tested.run.status, configuration: tested.configuration }, resources: [{ type: "run" as const, id: tested.run.id }] };
  }
}
