import type { BuilderAgentReference, BuilderWorkflowDesign } from "@orbit/runtime-contracts";
import { getBuiltinNodeDefinition, WORKFLOW_SCHEMA_VERSION, type BuiltinNodeConfigMap, type BuiltinWorkflowNode, type WorkflowEdge, type WorkflowInputRef, type NodeOutputRef, type WorkflowNode } from "@orbit/workflow-core";
import { z } from "zod";

const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/);
const type = z.enum(["string", "number", "integer", "boolean", "object", "array", "binary", "null", "any"]);
const from = z.string().max(240).regex(/^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/)
  .describe("input.字段 引用公开输入。步骤ID.result.字段 引用上游 Agent 的输出字段，步骤ID.result 引用整个输出对象。");
const field = z.object({ id, type }).strict();

/** 模型只填写串行步骤、变量和审批展示，正式图由既有组件契约生成。 */
export const serialWorkflowSchema = z.object({
  format: z.enum(["serial"]),
  name: z.string().trim().min(1).max(120),
  inputs: z.array(field.extend({ required: z.boolean() })).max(24),
  steps: z.array(z.object({ id,
    agent: z.number().int().min(1).max(12).describe("已核对目录中的 Agent 序号"),
    bindings: z.array(z.object({ key: z.string().trim().min(1).max(120), from }).strict()).max(32)
      .describe("Agent 入参映射，每项填写入参 key 和引用 from"),
  }).strict()).min(1).max(12).describe("依序列出固定版本步骤，每个 agent 序号至多出现一次。"),
  approval: z.array(z.object({ id, label: z.string().trim().min(1).max(120), from }).strict()).min(1).max(24).nullish(),
  outputs: z.array(field.extend({ from })).min(1).max(24),
}).strict();

/** 首轮串行工具参数，与完整图共用同一候选校验。 */
export function serialWorkflowToolSchema(versionCount: number) {
  return z.object({ design: serialWorkflowSchema.extend({ steps: serialWorkflowSchema.shape.steps.max(versionCount) }) }).strict();
}

/** 依据本轮原文确认精确版本，序号按首次提及顺序分配。 */
export function referencedWorkflowAgents(message: string, catalog: BuilderAgentReference[] = []) {
  const ids = [...new Set(message.match(/[\w-]+/g) ?? [])];
  const versions = new Map(catalog.map(agent => [agent.agentVersionId, agent]));
  return ids.flatMap(id => {
    const version = versions.get(id);
    return version ? [version] : [];
  }).slice(0, 12);
}

function node<T extends "start" | "agent" | "human-approval" | "end">(type: T, id: string, label: string, index: number, config: BuiltinNodeConfigMap[T]): BuiltinWorkflowNode<T> {
  const definition = getBuiltinNodeDefinition(type);
  return { kind: "builtin", type, id, label, version: definition.version, position: { x: 0, y: index * 160 }, config, ports: definition.createPorts(config) };
}

/** 展开固定版本串行方案，候选保存前继续走正式图校验。 */
export function expandSerialWorkflow(design: z.infer<typeof serialWorkflowSchema>, versions: readonly BuilderAgentReference[]): BuilderWorkflowDesign {
  const publicInputs = new Set(design.inputs.map(input => input.id));
  const upstream = new Set<string>();
  const usedVersions = new Set<number>();
  function resolve(reference: string): WorkflowInputRef | NodeOutputRef {
    const parts = reference.split(".");
    // 已执行步骤可带 step. 或 steps. 标记，保留名为 step 或 steps 的节点自身引用。
    if ((parts[0] === "step" || parts[0] === "steps") && parts[1] && parts[1] !== "result" && upstream.has(parts[1]) && parts[2] === "result") parts.shift();
    const [source = "", ...path] = parts;
    if (source === "input") {
      const [inputId, ...rest] = path;
      if (inputId && publicInputs.has(inputId)) return { scope: "workflow-input", inputId, ...(rest.length ? { path: rest } : {}) };
    }
    if (upstream.has(source) && path[0] === "result") {
      const fields = path.slice(1);
      return { scope: "node-output", nodeId: source, portId: "result", ...(fields.length ? { path: fields } : {}) };
    }
    throw new Error(`引用 ${reference} 无法解析，请使用 input.字段 或 上游步骤ID.result.字段。`);
  }

  const roles = [];
  const nodes: WorkflowNode[] = [node("start", "start", "开始", 0, { inputs: design.inputs.map(({ id, type, required }) => ({ id, name: id, dataType: type, required })) })];
  for (const step of design.steps) {
    if (["start", "end", "input", "approval"].includes(step.id) || upstream.has(step.id)) throw new Error(`步骤 ID ${step.id} 重复或已被保留。`);
    const version = versions[step.agent - 1];
    if (!version) throw new Error(`固定版本序号 ${step.agent} 不在本轮目录中。`);
    if (usedVersions.has(step.agent)) throw new Error(`固定版本序号 ${step.agent} 重复。将该角色的入参合并到同一步。若用户要求重复执行，请提交完整图。`);
    usedVersions.add(step.agent);
    roles.push({ id: step.id, purpose: version.name.slice(0, 240), agentVersionId: version.agentVersionId });
    if (new Set(step.bindings.map(binding => binding.key)).size !== step.bindings.length) throw new Error(`步骤 ${step.id} 的入参名重复。`);
    const inputBindings = Object.fromEntries(step.bindings.map(({ key, from }) => {
      // 只有首步没有上游输出，裸字段名可明确指向已声明的公开输入。
      const reference = upstream.size === 0 && publicInputs.has(from) ? `input.${from}` : from;
      return [key, { kind: "variable" as const, ref: resolve(reference) }];
    }));
    nodes.push(node("agent", step.id, version.name.slice(0, 120), nodes.length, { ...getBuiltinNodeDefinition("agent").createDefaultConfig(), agentProfileId: `role:${step.id}`, inputBindings }));
    upstream.add(step.id);
  }
  if (design.approval) nodes.push(node("human-approval", "approval", "人工审批", nodes.length, {
    ...getBuiltinNodeDefinition("human-approval").createDefaultConfig(),
    displayFields: design.approval.map(({ id, label, from }) => ({ id, label, value: { kind: "variable", ref: resolve(from) } })),
  }));
  nodes.push(node("end", "end", "结束", nodes.length, { outputs: design.outputs.map(({ id, type, from }) => ({ id, name: id, dataType: type, value: resolve(from) })) }));
  const edges: WorkflowEdge[] = nodes.slice(0, -1).map((source, index) => ({
    id: `edge-${index + 1}`, status: "valid",
    source: { nodeId: source.id, portId: source.type === "start" ? "out" : source.type === "human-approval" ? "approved" : "result" },
    target: { nodeId: nodes[index + 1]!.id, portId: "in" },
  }));
  return { roles, draft: { schemaVersion: WORKFLOW_SCHEMA_VERSION, id: "workflow-design", name: design.name, summary: "", revision: 0, createdAt: 0, updatedAt: 0, nodes, edges }, openQuestions: [] };
}
