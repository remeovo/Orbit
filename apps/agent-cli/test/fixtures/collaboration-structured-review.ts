import { getBuiltinNodeDefinition, type AgentVersion, type BuiltinNodeConfigMap, type BuiltinNodeType, type BuiltinWorkflowNode, type ValueOrVariable, type WorkflowDraft, type WorkflowJsonSchema } from "@orbit/workflow-core";

const properties: NonNullable<WorkflowJsonSchema["properties"]> = {
  fieldType: { type: "string", enum: ["boolean", "integer", "number", "string", "unknown"] },
};

/** 模型抽取字段的声明类型，原句里的显式通过与拒绝值由代码核对。 */
export const reviewProfile = {
  name: "验收规则提取",
  systemPrompt: "输入 field 指定要核对的字段，rule.clause 是原句。请识别该字段声明的类型，输出 fieldType。只按照字段声明判断，不根据示例值推断。布尔值用 boolean、整数用 integer、数字用 number、字符串用 string，没有明确声明用 unknown。",
  outputSchema: { type: "object", required: Object.keys(properties), properties, additionalProperties: false } satisfies WorkflowJsonSchema,
};

/** 供 Code 节点读取带编号的单行验收条款。 */
export const findClause = String.raw`
function findClause(document, ruleId) {
  if (!/^[A-Z]+-[0-9]+$/.test(ruleId)) throw new Error("验收编号无效。");
  const pattern = new RegExp("^([ \\t]*(?:[-*][ \\t]*)?(?:\\[" + ruleId + "\\][ \\t]*|" + ruleId + "[ \\t]*[：:][ \\t]*))(.+)$", "gm");
  const matches = [...document.matchAll(pattern)];
  if (matches.length !== 1) throw new Error("每份文档必须包含一条明确的目标验收条款。");
  return matches[0];
}
`;
/** 草稿、原文和人工确认共用的字面值提取。 */
export const readClause = String.raw`
function readClause(clause, field) {
  const occurrences = [];
  const segments = clause.split(/[；;。]/);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)) throw new Error("枚举验收字段无效。");
  // 以分号、句号区分显式结果。保留句内位置，避免把内容相同但类型不同的值合并。
  const literal = /"([^"\r\n]*)"|“([^”\r\n]*)”|\b(?:true|false)\b|(?<![A-Za-z0-9_])(?:-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?)(?![A-Za-z0-9_])/g;
  for (const segment of segments) {
    for (const match of segment.matchAll(literal)) {
      const quoted = match[1] ?? match[2];
      const value = quoted ?? JSON.parse(match[0]);
      occurrences.push({ id: occurrences.length + 1, literal: match[0], value, segment, offset: match.index });
    }
  }
  const missing = new RegExp("(?:缺少|遗漏|缺)\\s*" + field + "\\b");
  const rejectMissing = segments.some(segment => missing.test(segment) && /拒绝/.test(segment));
  const unselectedState = /(?:另一个|另一支|另一分支|未选分支)[^；;。]{0,14}已跳过/.test(clause) ? "skipped" : "unspecified";
  const declaration = new RegExp("\\b" + field + "\\b\\s*(?:必填\\s*(?:且为)?|为)\\s*(布尔(?:值)?|整数|数字|字符串)").exec(clause);
  const declaredType = declaration && { 布尔值: "boolean", 布尔: "boolean", 整数: "integer", 数字: "number", 字符串: "string" }[declaration[1]];
  return { clause, occurrences, rejectMissing, unselectedState, declaredType };
}
`;
const selectClause = findClause + readClause + `return readClause(findClause(input.document, input.ruleId)[2], input.field);`;

/** 核对字面类型并只替换目标条款。 */
export const reviewRules = `
function normalize(result, rule, field, ruleId) {
  const allowed = [], rejected = [];
  for (const occurrence of rule.occurrences) {
    const action = occurrence.segment.replace(/"[^"\\r\\n]*"|“[^”\\r\\n]*”/g, "");
    const explicitReject = /拒绝/.test(action);
    const explicitAllow = /执行|进入/.test(action);
    if (explicitReject === explicitAllow || /不(?:得|可|能|应|会)?(?:拒绝|执行|进入)|禁止|无需/.test(action)) {
      throw new Error("字面值分类缺少明确依据，待人工核对：" + ruleId);
    }
    (explicitReject ? rejected : allowed).push(occurrence.value);
  }
  return { field, fieldType: result.fieldType, allowed, rejected, rejectMissing: rule.rejectMissing, unselectedState: rule.unselectedState };
}
const overlap = facts => [...new Set(facts.allowed.filter(value => facts.rejected.includes(value)))];
const matchesDeclaredType = facts => facts.allowed.every(value => facts.fieldType === "integer" ? Number.isInteger(value) : typeof value === facts.fieldType);
const sameValues = (left, right) => new Set(left).size === new Set(right).size && left.every(value => right.includes(value));
function compareRule({ ruleId, field, sourceRule, draftRule, sourceFacts: sourceType, draftFacts: draftType }) {
  const sourceFacts = normalize(sourceType, sourceRule, field, ruleId);
  const draftFacts = normalize(draftType, draftRule, field, ruleId);
  if (!sourceRule.declaredType || sourceFacts.fieldType !== sourceRule.declaredType) {
    throw new Error("字段声明与结构化结果不一致，待人工核对：" + ruleId);
  }
  if (!sourceFacts.allowed.length || !matchesDeclaredType(sourceFacts)) {
    throw new Error("原文抽取结果含冲突或类型不明，待人工核对：" + ruleId);
  }
  const sourceConflicts = overlap(sourceFacts);
  const sameRule = sourceFacts.fieldType === draftFacts.fieldType &&
    sameValues(sourceFacts.allowed, draftFacts.allowed) && sameValues(sourceFacts.rejected, draftFacts.rejected) &&
    sourceFacts.rejectMissing === draftFacts.rejectMissing && sourceFacts.unselectedState === draftFacts.unselectedState;
  // 修订使用本条规范原文，保留该条里结构化字段未覆盖的其他行为和要求。
  return { ruleId, outcome: sourceConflicts.length ? "pending" : sameRule ? "unchanged" : "corrected", draftConflicts: overlap(draftFacts),
    verifiedRule: sourceFacts, sourceConflicts, sourceClause: sourceRule.clause };
}
function replaceClause(draft, ruleId, replacement) {
  const clause = findClause(draft, ruleId);
  const { index } = clause;
  return draft.slice(0, index) + clause[1] + replacement + draft.slice(index + clause[0].length);
}
`;
const reconcile = findClause + reviewRules + `
const { sourceConflicts, sourceClause, ...review } = compareRule(input);
if (sourceConflicts.length) throw new Error("原文抽取结果含冲突或类型不明，待人工核对：" + review.ruleId);
const text = review.outcome === "unchanged" ? input.draft : replaceClause(input.draft, review.ruleId, sourceClause);
return { text, review };
`;

/** 使用已有本地 Workflow 组件，固定两个独立事实抽取步骤，并从验证节点直接交付修订清单。 */
export function structuredReviewWorkflow(version: AgentVersion): WorkflowDraft {
  function node<T extends BuiltinNodeType>(id: string, type: T, config: BuiltinNodeConfigMap[T], index: number): BuiltinWorkflowNode<T> {
    const definition = getBuiltinNodeDefinition(type);
    return { id, kind: "builtin", type, version: definition.version, label: id, position: { x: 0, y: index * 160 }, config, ports: definition.createPorts(config) };
  }
  const input = (inputId: string): ValueOrVariable => ({ kind: "variable", ref: { scope: "workflow-input", inputId } });
  const output = (nodeId: string): Extract<ValueOrVariable, { kind: "variable" }> => ({ kind: "variable", ref: { scope: "node-output", nodeId, portId: "result" } });
  const select = (id: string, key: string, index: number) => node(id, "code", { language: "javascript", source: selectClause,
    inputs: { document: input(key), ruleId: input("ruleId"), field: input("field") } }, index);
  const facts = (id: string, key: string, index: number) => ({
    ...node(id, "agent", { ...getBuiltinNodeDefinition("agent").createDefaultConfig(), agentProfileId: version.agentProfileId, agentVersionId: version.id,
      outputSchema: version.outputSchema, inputBindings: { rule: output(key), field: input("field") } }, index),
    execution: { timeoutMs: 60_000, maxAttempts: 1 },
  });
  const nodes: WorkflowDraft["nodes"] = [
    node("start", "start", { inputs: ["text", "draft", "ruleId", "field"].map(id => ({ id, name: id, required: true, dataType: "string" })) }, 0),
    select("source-clause", "text", 1), facts("source-facts", "source-clause", 2),
    select("draft-clause", "draft", 3), facts("draft-facts", "draft-clause", 4),
    node("verify", "code", { language: "javascript", source: reconcile, inputs: {
      sourceFacts: output("source-facts"), draftFacts: output("draft-facts"), ruleId: input("ruleId"), field: input("field"), draft: input("draft"),
      sourceRule: output("source-clause"), draftRule: output("draft-clause"),
    } }, 5),
    node("end", "end", { outputs: [{ id: "report", name: "验收清单与审校记录", dataType: "object", value: output("verify").ref }] }, 6),
  ];
  return { id: "structured-review", schemaVersion: 2, name: "结构化验收审校", summary: "单条验收规则对照与汇总", revision: 0, createdAt: 1, updatedAt: 1, nodes,
    edges: nodes.slice(0, -1).map(({ id }, index) => ({ id: `edge-${index}`, status: "valid", source: { nodeId: id, portId: index === 0 ? "out" : "result" }, target: { nodeId: nodes[index + 1]!.id, portId: "in" } })) };
}
