import { builtinNodeRegistry, type BuiltinNodeConfigMap, type BuiltinNodeType, type BuiltinWorkflowNode, type WorkflowDraft } from "@orbit/workflow-core";
import type { BuilderWorkflowDesign } from "@orbit/runtime-contracts";
/** 真实组件注册表生成的 WORKFLOW 设计，用于工具协议、产品落地和执行联合验收。 */
export function builderWorkflowFixture(modelId = "fixture/test-model", shape: "serial" | "parallel" | "condition" = "serial"): BuilderWorkflowDesign {
  function node<T extends BuiltinNodeType>(id: string, type: T, config: BuiltinNodeConfigMap[T], y: number): BuiltinWorkflowNode<T> {
    const definition = builtinNodeRegistry.get(type)!;
    return { id, kind: "builtin", type, version: 1, label: id, position: { x: 0, y }, config, ports: definition.createPorts(config) };
  }
  const agentConfig = (role: string, source?: string) => ({ ...builtinNodeRegistry.get("agent")!.createDefaultConfig(), agentProfileId: `role:${role}`, inputBindings: source ? { text: { kind: "variable" as const, ref: { scope: "node-output" as const, nodeId: source, portId: "result", path: ["text"] } } } : { text: { kind: "variable" as const, ref: { scope: "workflow-input" as const, inputId: "text" } } } });
  const nodes: WorkflowDraft["nodes"] = [node("start", "start", { inputs: [{ id: "text", name: "原文", dataType: "string", required: true }] }, 0)];
  const edges: WorkflowDraft["edges"] = [];
  const edge = (source: string, sourcePort: string, target: string, targetPort = "in") => edges.push({ id: `${source}-${sourcePort}-${target}`, source: { nodeId: source, portId: sourcePort }, target: { nodeId: target, portId: targetPort }, status: "valid" });
  let last = "review", lastPort = "result";
  if (shape === "serial") {
    nodes.push(node("translate", "agent", agentConfig("translator"), 160), node("review", "agent", agentConfig("reviewer", "translate"), 320));
    edge("start", "out", "translate"); edge("translate", "result", "review");
  } else if (shape === "parallel") {
    nodes.push(node("parallel", "parallel", { branches: [{ id: "a", label: "翻译" }, { id: "b", label: "审校" }], maxConcurrency: 2, failurePolicy: "collect" }, 80), node("translate", "agent", agentConfig("translator"), 160), node("review", "agent", agentConfig("reviewer"), 160), node("merge", "merge", { parallelNodeId: "parallel", strategy: "by-branch", allowMissing: false }, 320));
    edge("start", "out", "parallel"); edge("parallel", "a", "translate"); edge("parallel", "b", "review"); edge("translate", "result", "merge", "branches"); edge("review", "result", "merge", "branches"); last = "merge";
  } else {
    nodes.push(node("condition", "condition", { mode: "boolean", expression: "true", inputBindings: {}, cases: [{ id: "true", label: "翻译", expression: "true" }, { id: "false", label: "审校", expression: "false" }] }, 80), node("translate", "agent", agentConfig("translator"), 160), node("review", "agent", agentConfig("reviewer"), 160), node("join", "variable", { assignments: [] }, 320));
    edge("start", "out", "condition"); edge("condition", "true", "translate"); edge("condition", "false", "review"); edge("translate", "result", "join"); edge("review", "result", "join"); last = "join";
  }
  nodes.push(node("end", "end", { outputs: [{ id: "result", name: "结果", value: { scope: "node-output", nodeId: last, portId: lastPort } }] }, 480)); edge(last, lastPort, "end");
  return { roles: ["translator", "reviewer"].map(id => ({ id, purpose: id === "translator" ? "翻译为中文" : "审查译文准确性", plan: { name: id, description: "", systemPrompt: id === "translator" ? "只翻译为中文，保留 Orbit 与数字。" : "只检查译文的术语与数字。", preferences: "简洁中文", modelId, skillIds: [] }, testInputs: { text: "Orbit shipped 120 items." } })), draft: { schemaVersion: 2, id: "design", name: `${shape} 翻译工作流`, summary: "协作设计的翻译与审校", revision: 0, createdAt: 1, updatedAt: 1, nodes, edges }, openQuestions: [] };
}
