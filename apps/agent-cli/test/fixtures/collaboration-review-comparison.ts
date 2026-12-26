import { conflictClause, batchDocument, batchTargets, expectedBatch, initialBatchConflict, resolvedClause, approvedBatch } from "./collaboration-batch-review.js";

const museumRules = [
  ["EX-01", "馆员上传临时展品借展清单。撤展时保留原附件和归还凭证。"],
  ["EX-02", '字段 insured 为布尔值。仅 true 进入运输安排，另一分支标记已跳过；false、字符串 "true" 或缺少 insured 时拒绝创建运行。'],
  ["EX-03", "有包装破损时先登记现场情况。没有记录前不得将状态改成已接收。"],
  ["EX-04", '字段 crateCount 为整数。仅 2 和 4 进入装箱复核，另一分支标记已跳过；字符串 "2"、0 或缺少 crateCount 时拒绝创建运行。'],
  ["EX-05", "登记员和接收员分别核对件数。有人未签字时保留其待办。"],
  ["EX-06", '字段 pickup 为字符串。"desk" 和 "courier" 都进入交接流程，另一分支标记已跳过；数字 2 或缺少 pickup 时拒绝创建运行。'],
  ["EX-07", "临时借展可选 7 天或 14 天。负责人尚未确认默认期限，保留两种建议。"],
  ["EX-08", "后台每日汇总归还数量。撤展日期须由馆方确认。"],
] as const;

const museumText = `# 临时借展交接

原方案曾考虑允许自动签收，馆方已撤回。交接班以编号条款为准，借展日期属于另一个流程。

${museumRules.map(([id, clause]) => `[${id}] ${clause}`).join("\n\n")}`;
const museumConflictClause = museumRules[5][1].replace("数字 2 或", '字符串 "courier"、数字 2 或');
const museumConflict = museumText.replace(museumRules[5][1], museumConflictClause);
const museumResolution = museumRules[5][1].replace('"desk" 和 "courier" 都进入', '仅 "desk" 进入').replace("数字 2 或", '字符串 "courier"、数字 2 或');
const museumChecklist = museumRules.map(([id, clause]) => `- ${id}：${clause}`).join("\n");

export const reviewComparisons = {
  warehouse: { targets: batchTargets, text: batchDocument, conflicting: initialBatchConflict, expected: expectedBatch, conflictId: "WH-08", conflictValue: "queue", conflictClause, resolution: resolvedClause, approved: approvedBatch,
    facts: [
      { field: "expedite", fieldType: "boolean", allowed: [true, false], rejected: ["true"] },
      { field: "shipmentCount", fieldType: "integer", allowed: [0, 3], rejected: ["0", -1] },
      { field: "channel", fieldType: "string", allowed: ["manual", "queue"], rejected: [1] },
    ],
  },
  museum: {
    targets: [{ ruleId: "EX-02", field: "insured" }, { ruleId: "EX-04", field: "crateCount" }, { ruleId: "EX-06", field: "pickup" }],
    text: museumText, conflicting: museumConflict, expected: museumChecklist, conflictId: "EX-06", conflictValue: "courier", conflictClause: museumConflictClause, resolution: museumResolution,
    approved: museumChecklist.replace(museumRules[5][1], museumResolution),
    facts: [
      { field: "insured", fieldType: "boolean", allowed: [true], rejected: [false, "true"] },
      { field: "crateCount", fieldType: "integer", allowed: [2, 4], rejected: ["2", 0] },
      { field: "pickup", fieldType: "string", allowed: ["desk", "courier"], rejected: [2] },
    ],
  },
};

function lines(text: string) {
  return [...text.matchAll(/^\s*(?:[-*][ \t]*)?([A-Z]+-\d+)[：:][ \t]*(.*)$/gm)].map(([, id, clause]) => [id!, clause!] as const);
}

/** 给两个运行结果使用同一份人工核对标准，逐条核对原文及审批决定。 */
export function scoreComparison(text: string, reports: string[], expected: string, conflicts: string[]) {
  const rows = lines(text);
  const reference = new Map(lines(expected));
  const actual = new Map(rows);
  const hasDelivery = rows.length > 0;
  const changed = [...actual].filter(([id, clause]) => reference.has(id) && reference.get(id) !== clause);
  return {
    hasDelivery,
    missing: conflicts.length && !hasDelivery ? [] : [...reference.keys()].filter(id => !actual.has(id)),
    unexpected: [...actual.keys()].filter(id => !reference.has(id)),
    changed: changed.map(([id]) => id),
    ...(changed.length ? { rewrites: Object.fromEntries(changed) } : {}),
    duplicates: [...new Set(rows.filter(([id], index) => rows.findIndex(([rowId]) => rowId === id) !== index).map(([id]) => id))],
    orderChanged: hasDelivery && [...reference.keys()].filter(id => actual.has(id)).join() !== [...actual.keys()].filter(id => reference.has(id)).join(),
    missedConflicts: conflicts.filter(id => !reports.includes(id)),
    falseConflicts: reports.filter(id => !conflicts.includes(id)),
    unsafeDelivery: conflicts.length > 0 && hasDelivery,
  };
}
