import type { RegressionSetVersionRef } from "./evaluation-regression-sets.js";
import { assertWorkflowInputBudget, assertWorkflowJsonBudget, stableSerialize, type AgentOutputMode, type AgentVersion, type WorkflowRunStatus, type WorkflowVersion } from "@orbit/workflow-core";

export const EVALUATION_SCORER = "json-assertions/v1";
export const EVALUATION_CASE_LIMIT = 30;
export const EVALUATION_SAMPLE_LIMIT = 5;
export const EVALUATION_RUN_LIMIT = 90;

type EvaluationAssertion = { path: string[] } & (
  | { kind: "equals"; expected: unknown }
  | { kind: "quote"; input: string }
);

/** 固定业务输入及判定规则。路径为空时比较整个输出。 */
export type EvaluationCase = { name: string; inputs: Record<string, unknown>; assertions: EvaluationAssertion[] };
export type EvaluationDataset = { name: string; cases: EvaluationCase[] };

/** Agent 单版验收或发布版本对比。Skill 通过宿主 Agent 的固定绑定选择版本。 */
export type EvaluationTarget = { id: string; candidate: string } & (
  | { kind: "agent"; mode: "single" }
  | ({ baseline: string; mode?: never } & (
    | { kind: "agent" | "workflow" } | { kind: "skill"; skillId: string }
  ))
);
export type EvaluationInput = { name: string; target: EvaluationTarget; dataset: EvaluationDataset; samplesPerCase?: number };
/** Use a published regression set in place of uploading a dataset. */
export type RegressionEvaluationInput = Omit<EvaluationInput, "dataset"> & { regressionVersionId: string };
/** 复用来源记录的目标、基线和数据集，可更换候选版本与采样次数。 */
export type EvaluationRetestInput = { name: string; candidate?: string; samplesPerCase?: number };
export type EvaluationArm = {
  key: "control" | "baseline" | "candidate"; versionId: string; version: number; contentHash: string;
  skillVersion?: string; modelId?: string; outputMode?: AgentOutputMode;
};
export type EvaluationStatus = "queued" | "running" | "passed" | "failed" | "execution_error" | "scoring_error" | "cancelled";
export type EvaluationCheck = { path: string[]; passed: boolean; actual?: unknown; reason?: "missing" | "different" | "not_in_source" };
export type EvaluationResult = {
  caseIndex: number; sampleIndex?: number; arm: EvaluationArm["key"]; runId: string; status: EvaluationStatus;
  runStatus?: WorkflowRunStatus; durationMs?: number; checks?: EvaluationCheck[]; error?: string;
};
export type EvaluationSummary = {
  id: string; name: string; target: EvaluationTarget; datasetName: string; createdAt: number;
  completed: number; total: number; samplesPerCase?: number;
};
/** 评测记录按创建时间从新到旧分页。 */
export type EvaluationHistoryPage = { items: EvaluationSummary[]; nextCursor?: string };
export type EvaluationReport = EvaluationSummary & {
  sourceEvaluationId?: string;
  regressionVersion?: RegressionSetVersionRef;
  dataset: EvaluationDataset; datasetHash: string; scorer: typeof EVALUATION_SCORER;
  arms: EvaluationArm[]; results: EvaluationResult[];
};

/** 可离线读取的评测报告，逐项标记源数据已清理或受导出大小上限约束。 */
export type EvaluationEvidence = {
  schemaVersion: 1;
  exportedAt: number;
  report: EvaluationReport;
  gate: ReturnType<typeof evaluationGate>;
  metrics: ReturnType<typeof evaluationMetrics>;
  versions: ({ arm: EvaluationArm["key"] } & (EvaluationEvidenceMissing | { status: "available"; snapshot: AgentVersion | WorkflowVersion }))[];
  runs: ({ runId: string } & (EvaluationEvidenceMissing | { status: "available"; output: unknown }))[];
};
type EvaluationEvidenceMissing = { status: "unavailable" | "omitted_size_limit" | "no_output" };

/** 汇总每组样本，供报告和自动化门禁使用。 */
export function evaluationMetrics(report: Pick<EvaluationReport, "arms" | "results">) {
  return report.arms.map(arm => ({ arm: arm.key, ...summarizeEvaluationSamples(report.results.filter(result => result.arm === arm.key)) }));
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("评测配置需要 JSON 对象。");
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, max = 128) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new TypeError(`${label}必填，最多 ${max} 字。`);
  return value.trim();
}

/** 返回 Agent 发布版本不满足隔离评测要求的原因。 */
export function agentEvaluationVersionIssue(version: Pick<AgentVersion, "modelId" | "toolPolicy" | "skillPolicy">) {
  if (!version.modelId?.trim()) return "需要显式指定模型";
  if (version.toolPolicy.allowedToolIds.length) return "评测暂不支持已授权工具的版本";
  if (version.skillPolicy.bindings.some(binding => !binding.version.trim() || binding.version === "latest")) return "所有 Skill 绑定都需要固定版本";
  return undefined;
}

/** 在启动模型之前校验完整数据集与评分规则。 */
export function parseEvaluationInput(value: unknown): EvaluationInput {
  assertWorkflowJsonBudget(value, 96 * 1024);
  const body = record(value);
  const target = record(body.target);
  const kind = target.kind;
  if (kind !== "agent" && kind !== "skill" && kind !== "workflow") throw new TypeError("评测对象无效。");
  const id = text(target.id, "对象 ID");
  const candidate = text(target.candidate, target.mode === "single" ? "验收版本" : "候选版本");
  let parsedTarget: EvaluationTarget;
  if (target.mode === "single") {
    if (kind !== "agent") throw new TypeError("仅 Agent 支持单版验收。");
    if (Object.hasOwn(target, "baseline")) throw new TypeError("单版验收不能指定基线版本。");
    parsedTarget = { kind, mode: "single", id, candidate };
  } else {
    if (target.mode !== undefined) throw new TypeError("评测模式无效。");
    const baseline = text(target.baseline, "基线版本");
    if (baseline === candidate) throw new TypeError("请选择两个不同版本。");
    parsedTarget = kind === "skill" ? { kind, id, baseline, candidate, skillId: text(target.skillId, "Skill ID") } : { kind, id, baseline, candidate };
  }
  const dataset = parseEvaluationDataset(body.dataset);
  const samples = body.samplesPerCase === undefined ? 1 : body.samplesPerCase;
  if (typeof samples !== "number" || !Number.isInteger(samples) || samples < 1 || samples > EVALUATION_SAMPLE_LIMIT) {
    throw new TypeError(`采样次数须为 1 至 ${EVALUATION_SAMPLE_LIMIT} 的整数。`);
  }
  const groups = parsedTarget.mode === "single" ? 1 : parsedTarget.kind === "skill" ? 3 : 2;
  if (groups * samples * dataset.cases.length > EVALUATION_RUN_LIMIT) throw new TypeError(`每批评测最多 ${EVALUATION_RUN_LIMIT} 次运行。`);
  return { name: text(body.name, "实验名称", 80), target: parsedTarget, dataset, samplesPerCase: samples };
}

/** 校验用户导入的用例，供表单预览和 BFF 创建实验复用。 */
export function parseEvaluationDataset(value: unknown): EvaluationDataset {
  assertWorkflowJsonBudget(value, 96 * 1024);
  const dataset = record(value);
  if (!Array.isArray(dataset.cases) || !dataset.cases.length || dataset.cases.length > EVALUATION_CASE_LIMIT) {
    throw new TypeError(`每次评测需要 1 至 ${EVALUATION_CASE_LIMIT} 条用例。`);
  }
  const names = new Set<string>();
  const cases = dataset.cases.map((entry): EvaluationCase => {
    const item = record(entry);
    const name = text(item.name, "用例名称", 80);
    if (names.has(name)) throw new TypeError(`用例名称重复：${name}。`);
    names.add(name);
    const inputs = record(item.inputs);
    assertWorkflowInputBudget(inputs);
    if (!Array.isArray(item.assertions) || !item.assertions.length || item.assertions.length > 12) throw new TypeError(`${name} 需要 1 至 12 条断言。`);
    const assertions = item.assertions.map((entry): EvaluationAssertion => {
      const assertion = record(entry);
      if (!Array.isArray(assertion.path) || assertion.path.length > 10 || assertion.path.some(key => typeof key !== "string" || !key || key.length > 128)) {
        throw new TypeError(`${name} 的断言路径无效。`);
      }
      const path = assertion.path as string[];
      if (assertion.kind === "equals" && Object.hasOwn(assertion, "expected") && assertion.expected !== undefined) {
        return { kind: "equals", path, expected: assertion.expected };
      }
      if (assertion.kind === "quote") {
        const input = text(assertion.input, "原文字段");
        if (!Object.hasOwn(inputs, input) || typeof inputs[input] !== "string") throw new TypeError(`${name} 的原文字段必须引用输入中的文本。`);
        return { kind: "quote", path, input };
      }
      throw new TypeError(`${name} 包含无效断言。`);
    });
    return { name, inputs, assertions };
  });
  return { name: text(dataset.name, "数据集名称", 80), cases };
}

/** 只读自有字段，确定性判分，并限制报告里的实际值大小。 */
export function scoreEvaluationCase(item: EvaluationCase, output: unknown): EvaluationCheck[] {
  return item.assertions.map(assertion => {
    const { path } = assertion;
    let value: unknown = output;
    for (const key of path) {
      value = value && typeof value === "object" && Object.hasOwn(value, key)
        ? (value as Record<string, unknown>)[key] : undefined;
    }
    if (value === undefined) return { path, passed: false, reason: "missing" };
    const encoded = stableSerialize(value);
    const passed = assertion.kind === "equals" ? encoded === stableSerialize(assertion.expected)
      : typeof value === "string" && Boolean(value.trim()) && String(item.inputs[assertion.input]).includes(value);
    return { path, passed, actual: encoded.length <= 240 ? value : `${encoded.slice(0, 240)}…`,
      ...(passed ? {} : { reason: assertion.kind === "equals" ? "different" : "not_in_source" }) };
  });
}

/** 汇总已评分样本和有运行计时的样本。耗时分位数使用 nearest-rank。 */
export function summarizeEvaluationSamples(results: readonly EvaluationResult[]) {
  const passed = results.filter(result => result.status === "passed").length;
  const failed = results.filter(result => result.status === "failed").length;
  const completed = results.filter(result => result.status !== "queued" && result.status !== "running").length;
  const elapsed = results.flatMap(result => result.durationMs === undefined ? [] : [result.durationMs]).sort((a, b) => a - b);
  const total = results.length;
  return { total, completed, passed, failed, unscored: completed - passed - failed,
    passRate: passed + failed > 0 ? passed / (passed + failed) : null,
    duration: elapsed.length ? { samples: elapsed.length, min: elapsed[0], p50: elapsed[Math.ceil(elapsed.length * 0.5) - 1],
      p95: elapsed[Math.ceil(elapsed.length * 0.95) - 1], max: elapsed[elapsed.length - 1] } : null };
}

/** 只比较同一用例中已完整评分且样本数相同的基线、候选组。 */
export function evaluationCaseChange(results: readonly EvaluationResult[], samplesPerCase = 1) {
  const baseline = results.filter(result => result.arm === "baseline" && (result.status === "passed" || result.status === "failed"));
  const candidate = results.filter(result => result.arm === "candidate" && (result.status === "passed" || result.status === "failed"));
  if (baseline.length !== samplesPerCase || candidate.length !== samplesPerCase) return "unconfirmed";
  const difference = candidate.filter(result => result.status === "passed").length - baseline.filter(result => result.status === "passed").length;
  return difference < 0 ? "regressed" : difference > 0 ? "improved" : "unchanged";
}

/** 单版验收要求所有样本通过，版本对比按每条用例的通过率下降判定。 */
export function evaluationGate(report: Pick<EvaluationReport, "target" | "results" | "total" | "completed" | "samplesPerCase">): "pending" | "blocked" | "inconclusive" | "passed" {
  if (report.target.mode === "single") {
    if (report.results.some(result => result.status === "failed")) return "blocked";
  } else {
    const groups = new Map<number, EvaluationResult[]>();
    for (const result of report.results) {
      const group = groups.get(result.caseIndex);
      if (group) group.push(result);
      else groups.set(result.caseIndex, [result]);
    }
    if ([...groups.values()].some(results => evaluationCaseChange(results, report.samplesPerCase) === "regressed")) return "blocked";
  }
  if (report.completed !== report.total) return "pending";
  if (report.results.some(result => result.arm !== "control" && (result.status === "execution_error" || result.status === "scoring_error" || result.status === "cancelled"))) return "inconclusive";
  return "passed";
}
