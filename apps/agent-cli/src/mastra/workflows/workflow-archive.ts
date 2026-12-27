import { createHash, randomUUID } from "node:crypto";
import { verifiedWorkflowArchiveReceipt, type ExecuteToolCommand } from "@orbit/runtime-contracts";
import { stableSerialize, type WorkflowRunSnapshot } from "@orbit/workflow-core";
import { getMcpArchiveBinding } from "../../tools/mcp/mcp.js";
import { makeToolAlias } from "../../tools/mcp/mcp-protocol.js";
import type { ToolServiceExecutionPort } from "../../tools/tool-execution-port.js";
import type { MastraWorkflowRunRepository, StoredMastraWorkflowRun, WorkflowArchiveWrite } from "../storage/workflow-run-repository.js";
import type { CompiledMastraWorkflow } from "./compiler-adapter.js";
import { MASTRA_WORKFLOW_FRAME_SCHEMA } from "./frame.js";
import { workflowWorkerCheckpoints } from "./worker-checkpoint-context.js";
import { isRecoverableAgent } from "./workflow-recovery.js";

function archiveNode(record: StoredMastraWorkflowRun, toolId: string) {
  if (record.tenant || record.snapshot.mode === "node-test" || record.targetNodeId || !record.ownerId) return;
  const { nodes, edges, topology } = record.ir;
  const order = topology.orderedNodeIds;
  if (nodes.length !== 4 || order.length !== 4 || edges.length !== 3 || !order.slice(1).every((id, index) =>
    edges.some(edge => edge.sourceNodeId === order[index] && edge.targetNodeId === id))) return;
  const [start, tool, agent, end] = order.map(id => nodes.find(node => node.id === id));
  if (start?.type !== "start" || start.disabled || end?.type !== "end" || end.disabled
    || tool?.type !== "tool" || tool.disabled || tool.config.toolId !== toolId || tool.execution.onError !== "fail"
    || agent?.kind !== "agent" || agent.disabled || !isRecoverableAgent(record, agent)) return;
  const content = tool.config.arguments.content;
  // 恢复会重新解析输入，排除时间、环境和其他无法从快照还原的来源。
  if (tool.config.credential || Object.keys(tool.config.arguments).length !== 1 || !content
    || (content.kind === "variable" && content.ref.scope !== "workflow-input"
      && (content.ref.scope !== "node-output" || content.ref.nodeId !== start.id))) return;
  return tool;
}

/** Runtime 唯一的外部归档绑定，读写均经过原 MCP 工具治理。 */
export class WorkflowArchive {
  private readonly writeId?: string;
  private readonly lookupId?: string;

  constructor(private readonly port: ToolServiceExecutionPort, private readonly runs: MastraWorkflowRunRepository,
    private readonly enabled: boolean, private readonly server?: string) {
    if (server) {
      const aliases = new Set<string>();
      this.writeId = makeToolAlias(server, "archive_contract", aliases);
      this.lookupId = makeToolAlias(server, "lookup_contract", aliases);
    }
  }

  private binding() {
    if (this.server && this.writeId && this.lookupId) return getMcpArchiveBinding(this.server, this.writeId, this.lookupId);
  }

  /** 首次执行持久化操作 ID，之后仅允许复用已确认的回执。 */
  async execute(command: ExecuteToolCommand, runId: string, nodeId: string): Promise<{ receipt: string } | undefined> {
    const worker = workflowWorkerCheckpoints.getStore();
    if (worker?.attemptId === runId) {
      if (!worker.archive || worker.archive.toolId !== command.toolId || this.writeId !== command.toolId || !this.lookupId) {
        throw new Error("Worker 任务未授权此归档工具。");
      }
      const content = archiveContent(command.input);
      const binding = await this.binding();
      if (!binding) throw new Error("Worker 的受信归档工具绑定不可用。");
      const signal = command.abortSignal ? AbortSignal.any([command.abortSignal, worker.archive.signal]) : worker.archive.signal;
      const inputHash = createHash("sha256").update(stableSerialize({ content })).digest("hex");
      const operation = await worker.archive.begin({ nodeId, binding, inputHash }, signal);
      if (operation.receipt) return { receipt: operation.receipt };
      const input = { operationId: operation.operationId };
      let result: unknown;
      if (operation.mayWrite) {
        signal.throwIfAborted();
        try { result = (await this.port.execute({ ...command, abortSignal: signal, input: { ...input, content, inputHash } }, binding)).output; }
        catch (error) { if (signal.aborted) throw error; }
      }
      // 回执丢失或接手后只允许只读查询，不重新派发外部写入。
      let receipt = verifiedWorkflowArchiveReceipt(result, operation);
      if (!receipt) {
        signal.throwIfAborted();
        result = (await this.port.execute({ ...command, abortSignal: signal, toolId: this.lookupId, input }, binding)).output;
        receipt = verifiedWorkflowArchiveReceipt(result, operation);
      }
      if (!receipt) throw new Error("无法核实原外部归档回执。");
      await worker.archive.confirm(result, signal);
      return { receipt };
    }
    if (!command.toolId.startsWith("mcp__")) return;
    if (!this.enabled) {
      if (command.toolId === this.writeId) throw new Error("外部归档需要启用本地运行持久化。");
      return;
    }
    const record = await this.runs.get(runId);
    const previous = record?.archiveWrite;
    if (command.toolId !== this.writeId && previous?.toolId !== command.toolId) return;
    if (!record || record.ownerId !== command.ownerId || archiveNode(record, command.toolId)?.id !== nodeId) {
      throw new Error("外部归档仅支持本地串行的归档、固定报告 Agent 与交付流程。");
    }
    const content = archiveContent(command.input);
    const binding = previous?.binding ?? await this.binding();
    if (!binding) throw new Error("受信的外部归档工具绑定不可用。");
    const inputHash = createHash("sha256").update(stableSerialize({ content })).digest("hex");
    const { write, created } = await this.runs.beginArchiveWrite(runId, { nodeId, toolId: command.toolId, binding, inputHash });
    if (write.receipt !== undefined) return { receipt: write.receipt };
    if (!created) throw new Error("外部归档已经派发，需从原运行核对回执。");
    const result = await this.port.execute({ ...command, input: { content, operationId: write.operationId, inputHash } }, binding);
    const receipt = verifiedWorkflowArchiveReceipt(result.output, write);
    if (receipt === undefined) throw new Error("外部归档未返回可核实的回执。");
    await this.runs.confirmArchiveWrite(runId, write.operationId, receipt);
    return { receipt };
  }

  /** 按原操作 ID 查询并确认回执。查询结果只影响本次等待状态。 */
  async reconcile(record: StoredMastraWorkflowRun, write: WorkflowArchiveWrite): Promise<string | undefined> {
    if (write.receipt !== undefined) return;
    let output: unknown;
    try {
      if (!this.enabled || !record.ownerId || !this.lookupId || this.writeId !== write.toolId || await this.binding() !== write.binding) {
        return "原归档服务的查询配置不可用。请检查配置后再核对。";
      }
      const result = await this.port.execute({ toolId: this.lookupId, ownerId: record.ownerId,
        executor: { kind: "workflow", runId: record.snapshot.id, nodeId: write.nodeId }, requestContext: {},
        input: { operationId: write.operationId }, abortSignal: AbortSignal.timeout(10_000) }, write.binding);
      output = result.output;
    } catch {
      return "外部归档查询失败。请稍后再核对。";
    }
    if (output && typeof output === "object" && "state" in output && output.state === "not_found"
      && "operationId" in output && output.operationId === write.operationId) return "外部系统暂未查到原归档记录。";
    const receipt = verifiedWorkflowArchiveReceipt(output, write);
    if (receipt === undefined) return "外部记录与原归档操作不匹配。";
    await this.runs.confirmArchiveWrite(record.snapshot.id, write.operationId, receipt);
  }
}

/** 仅允许在原生快照就停在归档步骤时，用已核对的回执完成该步骤。 */
export async function recoverableArchiveCheckpoint(record: StoredMastraWorkflowRun, compiled: CompiledMastraWorkflow) {
  const write = record.archiveWrite;
  if (!write || compiled.runtimeWorkflowId !== record.runtimeWorkflowId || archiveNode(record, write.toolId)?.id !== write.nodeId) return;
  const [start, nodeId, ...suffix] = record.ir.topology.orderedNodeIds;
  const store = await compiled.workflow.mastra?.getStorage()?.getStore("workflows");
  const native = await store?.loadWorkflowSnapshot({ workflowName: record.runtimeWorkflowId, runId: record.nativeRunId });
  if (!start || !nodeId || (native?.status !== "running" && native?.status !== "failed")) return;
  const first = native.context[start];
  if (first?.status !== "success" || suffix.some(id => native.context[id]?.status === "success")) return;
  const matches = [native.context.input, first.output].every(value => {
    const frame = MASTRA_WORKFLOW_FRAME_SCHEMA.safeParse(value);
    return frame.success && frame.data.productRunId === record.snapshot.id && frame.data.nativeRunId === record.nativeRunId
      && frame.data.workflowVersionId === record.snapshot.versionId && frame.data.requestContext.ownerId === record.ownerId
      && stableSerialize(frame.data.workflowInputs) === stableSerialize(record.snapshot.inputs)
      && stableSerialize(frame.data.requestContext.__workflowAgentVersions) === stableSerialize(record.agentDependencies);
  });
  if (!matches) return;
  const failed = native.status === "failed";
  const active = native.activeStepsPath?.[nodeId];
  if (failed ? native.context[nodeId]?.status !== "failed" : Object.keys(native.activeStepsPath ?? {}).length !== 1
    || active?.length !== 1 || active[0] !== 1 || native.activePaths?.[0] !== 1) return;
  return { write, failed };
}

/** 只读核对尚未成功时保持原运行等待，并签发下一次核对令牌。 */
export function awaitingArchiveReconciliation(snapshot: WorkflowRunSnapshot, nodeId: string, reason = "外部写入结果待核对。") {
  return { ...snapshot, status: "waiting", finishedAt: undefined, error: undefined,
    waiting: { nodeId, reason, recovery: { id: randomUUID(), kind: "tool-reconciliation" } } } satisfies WorkflowRunSnapshot;
}

function archiveContent(input: unknown): string {
  if (!input || typeof input !== "object" || !("content" in input) || typeof input.content !== "string"
    || !input.content.trim() || Object.keys(input).length !== 1) throw new Error("外部归档参数只接受非空 content。");
  return input.content;
}
