import { describe, expect, it } from "vitest";
import { builtinNodeRegistry, type WorkflowIRNode } from "@orbit/workflow-core";
import { createBasicWorkflowExecutors } from "../../../../src/workflows/executors/basic.js";
import { WorkflowVariableContext } from "../../../../src/workflows/context.js";
import type { WorkflowExecutorContext } from "../../../../src/workflows/executor-registry.js";

function executorContext(node: WorkflowIRNode, variables: WorkflowVariableContext, inputs: Record<string, unknown> = {}): WorkflowExecutorContext {
  return { runId: "run", node, inputs, variables, signal: new AbortController().signal, emitLog: () => {}, emitDelta: () => {} };
}

function irNode(type: WorkflowIRNode["type"], config: unknown, ports: WorkflowIRNode["ports"]): WorkflowIRNode {
  return { id: type, type, nodeVersion: 1, label: type, disabled: false, config: config as WorkflowIRNode["config"], ports, executor: { id: `workflow.${type}`, version: 1 }, execution: { timeoutMs: 1_000, maxAttempts: 1, retryBackoffMs: 0, idempotent: true, onError: "fail" } };
}

describe("basic workflow executors", () => {
  it("显式绑定 value=null 不被连线数据替换", async () => {
    const config = { ...builtinNodeRegistry.get("condition")!.createDefaultConfig(), expression: "value === null", inputBindings: { value: { kind: "literal" as const, value: null } } };
    const executor = createBasicWorkflowExecutors().find((item) => item.identity.id === "workflow.condition")!;
    await expect(executor.execute(executorContext(irNode("condition", config, { inputs: [], outputs: [] }), new WorkflowVariableContext({ inputs: {} }), { in: { value: "from-wire" } }))).resolves.toMatchObject({ selectedPortIds: ["true"], outputs: { value: true } });
  });

  it.each([true, false])("默认条件根据主表达式选择 %s 分支，而不是总选第一条", async (approved) => {
    const config = builtinNodeRegistry.get("condition")!.createDefaultConfig();
    config.expression = "value.approved === true";
    const node = irNode("condition", config, { inputs: [], outputs: [] });
    const executor = createBasicWorkflowExecutors().find((item) => item.identity.id === "workflow.condition")!;
    await expect(executor.execute(executorContext(node, new WorkflowVariableContext({ inputs: {} }), { in: { approved } }))).resolves.toMatchObject({ selectedPortIds: [String(approved)] });
  });

  it("旧默认条件修正 false 路由，旧自定义规则和兜底保持顺序语义", async () => {
    const config = builtinNodeRegistry.get("condition")!.createDefaultConfig();
    delete config.mode;
    config.expression = "value > 10";
    const executor = createBasicWorkflowExecutors().find((item) => item.identity.id === "workflow.condition")!;
    const variables = new WorkflowVariableContext({ inputs: {} });
    await expect(executor.execute(executorContext(irNode("condition", config, { inputs: [], outputs: [] }), variables, { in: 0 }))).resolves.toMatchObject({ selectedPortIds: ["false"] });
    config.cases = [{ id: "high", label: "高", expression: "value > 10" }, { id: "other", label: "其他", expression: "true" }];
    await expect(executor.execute(executorContext(irNode("condition", config, { inputs: [], outputs: [] }), variables, { in: 0 }))).resolves.toMatchObject({ selectedPortIds: ["other"] });
  });

  it("模板汇总保留上游 Agent 结构化输出的字段", async () => {
    const variables = new WorkflowVariableContext({ inputs: {} });
    const review = { approved: false, findings: [{ id: "AC-03", detail: "检查历史记录" }] };
    variables.setNodeOutput("review", { result: review });
    const config = {
      template: "审校汇总\n{{review}}\n通过：{{approved}}",
      variables: {
        review: { kind: "variable", ref: { scope: "node-output", nodeId: "review", portId: "result" } },
        approved: { kind: "variable", ref: { scope: "node-output", nodeId: "review", portId: "result", path: ["approved"] } },
      },
    };
    const executor = createBasicWorkflowExecutors().find((item) => item.identity.id === "workflow.template")!;
    const result = await executor.execute(executorContext(irNode("template", config, { inputs: [], outputs: [] }), variables));
    const [title, renderedReview, approved] = String(result.outputs.text).split("\n");
    expect(title).toBe("审校汇总");
    expect(renderedReview).toBe(JSON.stringify(review));
    expect(approved).toBe("通过：false");
  });

  it("结束节点按声明返回活动分支的文本，拒绝把汇合对象当字符串输出", async () => {
    const variables = new WorkflowVariableContext({ inputs: {} });
    const executors = new Map(createBasicWorkflowExecutors().map(executor => [executor.identity.id, executor]));
    const ports = { inputs: [], outputs: [] };
    const text = "Orbit 已发出 120 件商品。";
    const join = irNode("variable", { assignments: [] }, ports);
    const collected = await executors.get("workflow.variable")!.execute(executorContext(join, variables, { in: text }));
    variables.setNodeOutput("collect", collected.outputs);
    const result = { scope: "node-output", nodeId: "collect", portId: "result" };
    const executeEnd = (value: unknown, dataType?: string) => executors.get("workflow.end")!.execute(executorContext(
      irNode("end", { outputs: [{ id: "text", name: "处理结果", value, dataType }] }, ports), variables,
    ));
    await expect(executeEnd(result, "string")).rejects.toThrow("end.text 应为 string，实际为 object");
    await expect(executeEnd({ ...result, path: ["missing"] }, "string")).rejects.toThrow("end.text 应为 string，实际为 undefined");
    await expect(executeEnd({ ...result, path: ["in"] }, "string")).resolves.toEqual({ outputs: { text } });
    await expect(executeEnd(result)).resolves.toEqual({ outputs: { text: { in: text } } });
  });

  it("执行 Start、Template、Variable、Condition 和 End 节点", async () => {
    const executors = new Map(createBasicWorkflowExecutors().map((item) => [item.identity.id, item]));
    const variables = new WorkflowVariableContext({ inputs: { name: "Orbit", score: 9 } });

    const start = irNode("start", { inputs: [{ id: "name", name: "名称", dataType: "string" }] }, { inputs: [], outputs: [] });
    const startResult = await executors.get("workflow.start")!.execute(executorContext(start, variables));
    expect(startResult.outputs).toMatchObject({ "input:name": "Orbit" });
    variables.setNodeOutput("start", startResult.outputs);

    const template = irNode("template", { template: "Hello {{name}}", variables: { name: { kind: "variable", ref: { scope: "workflow-input", inputId: "name" } } } }, { inputs: [], outputs: [] });
    await expect(executors.get("workflow.template")!.execute(executorContext(template, variables))).resolves.toEqual({ outputs: { text: "Hello Orbit" } });

    const variable = irNode("variable", { assignments: [{ key: "score", value: { kind: "variable", ref: { scope: "workflow-input", inputId: "score" } } }] }, { inputs: [], outputs: [] });
    await expect(executors.get("workflow.variable")!.execute(executorContext(variable, variables))).resolves.toEqual({ outputs: { score: 9 } });

    const condition = irNode("condition", { expression: "score >= 8", cases: [{ id: "yes", label: "是", expression: "score >= 8" }, { id: "no", label: "否", expression: "score < 8" }] }, { inputs: [], outputs: [] });
    await expect(executors.get("workflow.condition")!.execute(executorContext(condition, variables, { score: 9 }))).resolves.toMatchObject({ selectedPortIds: ["yes"] });

    const end = irNode("end", { outputs: [{ id: "answer", name: "结果", value: { scope: "workflow-input", inputId: "name" } }] }, { inputs: [], outputs: [] });
    await expect(executors.get("workflow.end")!.execute(executorContext(end, variables))).resolves.toEqual({ outputs: { answer: "Orbit" } });
  });
});
