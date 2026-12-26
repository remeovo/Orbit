import { getBuiltinNodeDefinition, type AgentVersion, type BuiltinNodeConfigMap, type BuiltinNodeType, type BuiltinWorkflowNode, type ValueOrVariable, type WorkflowDraft, type WorkflowJsonSchema } from "@orbit/workflow-core";
import { findClause, readClause, reviewProfile, reviewRules } from "./collaboration-structured-review.js";

export const batchTargets = [
  { ruleId: "WH-02", field: "expedite" },
  { ruleId: "WH-05", field: "shipmentCount" },
  { ruleId: "WH-08", field: "channel" },
] as const;

const rules = [
  ["WH-01", "值班员从主对话上传一份调度交接单。右栏显示此次运行的仓区、发起人和原文附件名。刷新页面后从会话记录打开原运行，可以定位到原附件和对应草稿修订。查看历史期间不得创建新运行。"],
  ["WH-02", '字段 expedite 为布尔值。传入 true 或 false 只执行获选分支，另一分支显示已跳过；字符串 "true" 或缺少 expedite 时拒绝创建运行。'],
  ["WH-03", "校验失败时，右栏应指出字段和失败原因。修正后的通知由操作者手动重发。草稿试跑只读取当前已保存的修订，过期时仍保留与最新契约兼容的输入。管理员此前提出自动覆盖旧修订，此方案已撤回。"],
  ["WH-04", "翻译与数量核对并行执行，两边使用同一份通知。数量核对失败时，历史可查看已返回的译文和另一支的错误。查询详情不能触发重跑。值班员应能从右栏查看实际固定版本与运行当时的节点名称。"],
  ["WH-05", '字段 shipmentCount 为整数。仅 0 和 3 进入出货复核，另一分支标记已跳过；字符串 "0"、-1 或缺少 shipmentCount 时拒绝创建运行。'],
  ["WH-06", "人工确认前保留已经完成的节点结果。测试人员可在等待期间重启 Runtime，再回到同一运行提交决定。重启是演练步骤，产品不会自行重启。相同决定重复提交时不得重复执行后续节点。"],
  ["WH-07", "审批暂停时，查询偶发返回 HTTP 503。恢复后继续显示原运行及其等待状态。测试员分别验证批准和取消，取消后不能执行交付。记录首次启动、确认决定和结束时间，作为交接班的核对线索。"],
  ["WH-08", '字段 channel 为字符串。"manual" 和 "queue" 都进入人工复核，另一分支标记已跳过；数字 1 或缺少 channel 时拒绝创建运行。'],
  ["WH-09", "确认某个 Agent 的新版本独立试跑成功后，只替换对应节点的固定版本。试跑时保留原连接和已发布基准，按原输入发起新运行，并在运行详情核对新旧版本与产物记录。"],
  ["WH-10", "运行历史每页展示多少条仍待运营负责人确认。不同版本提出 20 条与 50 条，均未定稿。验收先检查活动运行优先、分页可用和详情只读，留待确认的问题继续留在清单。"],
  ["WH-11", "测试数据使用合成通知。审校只面向编号和字段列表中的规则，保留其余条款的原始文字与排序。交付时保留每条的审校结论和原运行身份，供下个班次从同一会话查找。"],
] as const;

export const conflictClause = rules[7][1].replace("数字 1 或", '字符串 "queue"、数字 1 或');
export const resolvedClause = rules[7][1].replace('"manual" 和 "queue" 都进入', '仅 "manual" 进入').replace("数字 1 或", '字符串 "queue"、数字 1 或');
const edits: Record<string, string> = {
  "WH-02": rules[1][1].replace("true 或 false 只执行获选分支，另一分支显示已跳过", '字符串 "true" 或布尔 false 执行获选分支'),
  "WH-05": rules[4][1].replace("仅 0 和 3 进入", '仅字符串 "0" 和 3 进入'),
};
export const batchDocument = `# 夜班仓储发货与复核验收\n\n发货班次从两个仓区汇总工作单。旧演示材料曾以最终画面相同作为保存无冲突的证据，但不同班次分别保存时仍须按以下流程确认。文中的样例用于验收，通知渠道和数据库保留周期仍另行讨论。\n\n${rules.map(([id, clause]) => `[${id}] ${clause}`).join("\n\n")}\n\n交付前记录验证所用环境、通知原文、固定角色及运行历史。仅核对被指定的枚举规则，现场保留其他独立条款。`;
export const batchDraft = rules.map(([id, clause]) => `- ${id}：${edits[id] ?? clause}`).join("\n");
export const expectedBatch = rules.map(([id, clause]) => `- ${id}：${clause}`).join("\n");
export const initialBatchConflict = batchDocument.replace(rules[7][1], conflictClause);
export const approvedBatch = expectedBatch.replace(rules[7][1], resolvedClause);

/** 按编号固定原文的类型字段，有独立草稿时同时校验草稿类型。 */
export function groupedReviewProfile(targets: readonly { ruleId: string }[], indexed = false) {
  const fieldType = reviewProfile.outputSchema.properties.fieldType!;
  const facts: Record<string, WorkflowJsonSchema> = indexed ? { sourceType: fieldType } : { sourceType: fieldType, draftType: fieldType };
  const result = { type: "object", properties: facts, required: Object.keys(facts), additionalProperties: false } satisfies WorkflowJsonSchema;
  const properties = Object.fromEntries(targets.map(({ ruleId }) => [ruleId, result]));
  return {
    name: "合并提取验收规则类型",
    systemPrompt: (indexed
      ? "输入 rules 按条款编号提供 field 和 sourceClause（原文）。将本条指定字段的声明类型填入 sourceType。"
      : "输入 rules 按条款编号提供 field、sourceClause（原文）、draftClause（草稿）。对每个编号，分别读两句中指定字段的声明，把原文类型填入 sourceType、草稿类型填入 draftType。")
      + "只看声明，不从可接受值或拒绝值推断。布尔值用 boolean、整数用 integer、数字用 number、字符串用 string，无明确声明用 unknown。JSON 的每个编号只出现一次，使用输入中的编号作为键。",
    outputSchema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false } satisfies WorkflowJsonSchema,
  };
}

// 附件契约：每个条款占一个物理行，正文段落与条款之间有空行。
const decomposeIndexed = String.raw`
const clauses = new Map();
let previousId;
for (const [index, line] of input.text.split(/\r?\n/).entries()) {
  if (/^[ \t]*(?:\x60{3,}|~{3,})|[\r\u2028\u2029]/.test(line)) {
    throw new Error("代码围栏或特殊换行需先人工整理，第 " + (index + 1) + " 行。");
  }
  if (!line.trim()) {
    previousId = undefined;
    continue;
  }
  const match = /^\[([A-Z]+-\d+)\][ \t]+(\S.*)$/.exec(line);
  if (!match) {
    if (/^[ \t]*(?:[-*>][ \t]*)?(?:\[[A-Z]+-\d+|[A-Z]+-\d+[ \t]*[：:])/.test(line)) {
      throw new Error("条款格式不明确，第 " + (index + 1) + " 行。");
    }
    if (previousId) throw new Error("续行需先人工整理：" + previousId);
    continue;
  }
  const [, id, clause] = match;
  if (clauses.has(id)) throw new Error("编号重复：" + id);
  clauses.set(id, clause);
  previousId = id;
}
for (const id of input.ruleIds) {
  if (!clauses.has(id)) throw new Error("缺少目标条款：" + id);
}
return [...clauses].map(([id, clause]) => "- " + id + "：" + clause).join("\n");
`;

const checkBatch = findClause + readClause + reviewRules + `
const { text, draft, ruleIds } = input;
const listIds = document => [...document.matchAll(/^[ \\t]*(?:[-*][ \\t]*)?(?:\\[([A-Z]+-\\d+)\\]|([A-Z]+-\\d+)[：:])/gm)].map(match => match[1] ?? match[2]);
const sourceIds = listIds(text), draftIds = listIds(draft);
if (new Set(sourceIds).size !== sourceIds.length || JSON.stringify(sourceIds) !== JSON.stringify(draftIds)) {
  throw new Error("拆解结果缺少、重复、增加或重排编号，待人工核对。");
}
for (const id of sourceIds) {
  if (!ruleIds.includes(id) && findClause(text, id)[2] !== findClause(draft, id)[2]) {
    throw new Error("拆解改写了非审校条款：" + id);
  }
}
const reviews = ruleIds.map(ruleId => {
  const pair = input.paired?.[ruleId];
  const facts = input.groupedFacts?.[ruleId];
  const evidence = pair ? {
    ruleId, field: pair.field,
    sourceRule: readClause(pair.sourceClause, pair.field), draftRule: readClause(pair.draftClause ?? pair.sourceClause, pair.field),
    sourceFacts: { fieldType: facts.sourceType }, draftFacts: { fieldType: pair.draftClause === undefined ? facts.sourceType : facts.draftType },
  } : Object.fromEntries(["ruleId", "field", "sourceRule", "draftRule", "sourceFacts", "draftFacts"].map(key => [key, input[ruleId + "-" + key]]));
  const review = compareRule(evidence);
  // 字段值相同仍可能丢失原句的其他要求，最终清单以原文为准。
  if (review.outcome === "unchanged" && review.sourceClause !== findClause(draft, ruleId)[2]) return { ...review, outcome: "corrected" };
  return review;
});
const pending = reviews.filter(item => item.outcome === "pending");
return { pending, reviews, draft };
`;
const summarize = findClause + readClause + reviewRules + `
const { batch, approval } = input;
const decisions = approval?.data?.resolvedClauses ?? {};
if (!sameValues(Object.keys(decisions), batch.pending.map(item => item.ruleId))) throw new Error("请为每条冲突提供唯一的确认条款。");
let text = batch.draft;
const reviews = batch.reviews.map(item => {
  const { sourceConflicts, sourceClause, ...review } = item;
  if (review.outcome === "corrected") text = replaceClause(text, review.ruleId, sourceClause);
  if (review.outcome !== "pending") return review;
  const replacement = decisions[review.ruleId];
  if (typeof replacement !== "string" || !replacement.trim() || /[\\r\\n]/.test(replacement)) throw new Error("确认条款必须是单行文本：" + review.ruleId);
  const previous = review.verifiedRule;
  const rule = readClause(replacement, previous.field);
  const confirmed = normalize({ fieldType: rule.declaredType }, rule, previous.field, review.ruleId);
  const resolved = sourceConflicts.every(value => confirmed.allowed.includes(value) !== confirmed.rejected.includes(value));
  if (confirmed.fieldType !== previous.fieldType || !matchesDeclaredType(confirmed) || overlap(confirmed).length || !resolved ||
      confirmed.rejectMissing !== previous.rejectMissing || confirmed.unselectedState !== previous.unselectedState ||
      !sameValues(confirmed.allowed.filter(value => !sourceConflicts.includes(value)), previous.allowed.filter(value => !sourceConflicts.includes(value))) ||
      !sameValues(confirmed.rejected.filter(value => !sourceConflicts.includes(value)), previous.rejected.filter(value => !sourceConflicts.includes(value)))) {
    throw new Error("确认条款须解决冲突并保留其他已确定行为：" + review.ruleId);
  }
  text = replaceClause(text, review.ruleId, replacement);
  return { ...review, outcome: "confirmed", verifiedRule: confirmed, sourceConflicts };
});
return { text, reviews };
`;

/** 使用单条审校的规则校验，组合成隔离的长文档 Workflow。 */
export function batchReviewWorkflow(reviewer: AgentVersion, decomposer: AgentVersion | undefined, targets: readonly { ruleId: string; field: string }[] = batchTargets, mode: "serial" | "grouped" = "serial"): WorkflowDraft {
  const nodes: WorkflowDraft["nodes"] = [], edges: WorkflowDraft["edges"] = [];
  const edge = (from: string, portId: string, to: string) => edges.push({ id: `${from}-${portId}-${to}`, status: "valid", source: { nodeId: from, portId }, target: { nodeId: to, portId: "in" } });
  function add<T extends BuiltinNodeType>(id: string, type: T, config: BuiltinNodeConfigMap[T]): BuiltinWorkflowNode<T> {
    const definition = getBuiltinNodeDefinition(type);
    const node: BuiltinWorkflowNode<T> = { id, kind: "builtin", type, version: definition.version, label: id, position: { x: 0, y: nodes.length * 160 }, config, ports: definition.createPorts(config) };
    nodes.push(node);
    return node;
  }
  const input: ValueOrVariable = { kind: "variable", ref: { scope: "workflow-input", inputId: "text" } };
  const output = (nodeId: string, portId = "result", path?: string[]) => ({ kind: "variable" as const, ref: { scope: "node-output" as const, nodeId, portId, ...(path ? { path } : {}) } });
  function agent(id: string, version: AgentVersion, inputBindings: Record<string, ValueOrVariable>) {
    const node = add(id, "agent", { ...getBuiltinNodeDefinition("agent").createDefaultConfig(), agentProfileId: version.agentProfileId, agentVersionId: version.id, outputSchema: version.outputSchema, inputBindings });
    node.execution = { timeoutMs: 60_000, maxAttempts: 1 };
  }
  add("start", "start", { inputs: [{ id: "text", name: "原文", dataType: "string", required: true }] });
  const ruleIds = { kind: "literal", value: targets.map(target => target.ruleId) } as const;
  if (decomposer) {
    agent("decompose", decomposer, { text: input });
  } else {
    add("decompose", "code", { language: "javascript", source: decomposeIndexed, inputs: { text: input, ruleIds } });
  }
  edge("start", "out", "decompose");
  const draft = output("decompose", "result", decomposer ? ["text"] : undefined);
  const evidence: Record<string, ValueOrVariable> = {};
  let previous = "decompose";
  if (mode === "grouped") {
    add("collect-clauses", "code", {
      language: "javascript",
      source: findClause + `return Object.fromEntries(input.targets.map(({ ruleId, field }) => [ruleId, {
        field, sourceClause: findClause(input.text, ruleId)[2],
        ${decomposer ? 'draftClause: findClause(input.draft, ruleId)[2],' : ''}
      }]));`,
      inputs: { text: input, ...(decomposer ? { draft } : {}), targets: { kind: "literal", value: [...targets] } },
    });
    edge("decompose", "result", "collect-clauses");
    evidence.paired = output("collect-clauses");
    agent("review-all", reviewer, { rules: evidence.paired });
    edge("collect-clauses", "result", "review-all");
    evidence.groupedFacts = output("review-all");
    previous = "review-all";
  } else {
    for (const target of targets) {
      const field = { kind: "literal" as const, value: target.field };
      const ruleId = { kind: "literal" as const, value: target.ruleId };
      const check = { field, ruleId } as Record<string, ValueOrVariable>;
      for (const [side, document] of [["source", input], ["draft", draft]] as const) {
        const clause = `${target.ruleId}-${side}-clause`, facts = `${target.ruleId}-${side}-facts`;
        add(clause, "code", { language: "javascript", source: findClause + readClause + `return readClause(findClause(input.document, input.ruleId)[2], input.field);`, inputs: { document, field, ruleId } });
        edge(previous, "result", clause);
        agent(facts, reviewer, { field, rule: output(clause) });
        edge(clause, "result", facts);
        check[`${side}Rule`] = output(clause);
        check[`${side}Facts`] = output(facts);
        previous = facts;
      }
      for (const [key, value] of Object.entries(check)) evidence[`${target.ruleId}-${key}`] = value;
    }
  }
  add("verify", "code", { language: "javascript", source: checkBatch, inputs: { text: input, draft, ruleIds, ...evidence } });
  edge(previous, "result", "verify");
  const batch = output("verify");
  const condition = getBuiltinNodeDefinition("condition").createDefaultConfig();
  add("needs-confirmation", "condition", { ...condition, expression: "batch.pending.length > 0", inputBindings: { batch } });
  edge("verify", "result", "needs-confirmation");
  add("confirmation-details", "code", { language: "javascript", inputs: { batch },
    source: `return { rules: input.batch.pending.map(({ ruleId, sourceClause, sourceConflicts }) => ({ ruleId, sourceClause, sourceConflicts })) };`,
  });
  edge("needs-confirmation", "true", "confirmation-details");
  add("confirm", "human-approval", { ...getBuiltinNodeDefinition("human-approval").createDefaultConfig(),
    displayFields: [{ id: "review", label: "待确认冲突", value: output("confirmation-details") }],
    decisionSchema: { type: "object", properties: { resolvedClauses: { type: "object", title: "确认后的条款（按编号填写）" } }, additionalProperties: false },
  });
  edge("confirmation-details", "result", "confirm");
  add("summarize", "code", { language: "javascript", source: summarize, inputs: { batch, approval: output("confirm", "approved") } });
  edge("needs-confirmation", "false", "summarize");
  edge("confirm", "approved", "summarize");
  add("end", "end", { outputs: [{ id: "report", name: "最终清单与审校记录", dataType: "object", value: output("summarize").ref }] });
  edge("summarize", "result", "end");
  return { id: "batch-review", name: !decomposer ? "原文编号提取与审校" : mode === "grouped" ? "拆解与合并审校" : "拆解与多条验收规则审校", summary: "长文档拆解、结构化审校、人工确认与交付", revision: 0, schemaVersion: 2, createdAt: 1, updatedAt: 1, nodes, edges };
}
