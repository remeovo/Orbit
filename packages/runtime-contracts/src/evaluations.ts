import { parseEvaluationFollowUps, type EvaluationTurnEvidence } from "./evaluation-dialogue.js";
import { EVALUATION_TOOL_TRACE_LIMIT, isEvaluationToolId, parseEvaluationToolFixtures,
  type EvaluationToolAssertion, type EvaluationToolCall, type EvaluationToolFixture } from "./evaluation-tools.js";
import { parseEvaluationGatePolicy, type EvaluationGateDecision, type EvaluationGatePolicy, type EvaluationGateStatus } from "./evaluation-gate.js";
import type { RegressionSetVersionRef } from "./evaluation-regression-sets.js";
import { assertWorkflowInputBudget, assertWorkflowJsonBudget, stableSerialize, type AgentOutputMode, type AgentVersion, type WorkflowRunStatus, type WorkflowVersion } from "@orbit/workflow-core";

export * from "./evaluation-gate.js";
export * from "./evaluation-dialogue.js";
export * from "./evaluation-tools.js";

export const EVALUATION_SCORER = "json-assertions/v1";
export const EVALUATION_TOOL_SCORER = "json-and-tool-assertions/v2";
export const EVALUATION_DIALOGUE_SCORER = "dialogue-assertions/v3";
export type EvaluationScorer = typeof EVALUATION_SCORER | typeof EVALUATION_TOOL_SCORER | typeof EVALUATION_DIALOGUE_SCORER;
export const EVALUATION_CASE_LIMIT = 30;
export const EVALUATION_SAMPLE_LIMIT = 5;
export const EVALUATION_RUN_LIMIT = 90;

export type EvaluationAssertion = EvaluationToolAssertion | ({ path: string[] } & (
  | { kind: "equals"; expected: unknown }
  | { kind: "quote"; input: string }
));

/** Fixed input and assertions for a single turn. */
export type EvaluationTurn = { inputs: Record<string, unknown>; assertions: EvaluationAssertion[] };
/** A case starts with one turn and can include scripted follow-up turns. */
export type EvaluationCase = EvaluationTurn & { name: string; toolFixtures?: EvaluationToolFixture[]; followUps?: EvaluationTurn[] };
export type EvaluationTurnResult = EvaluationTurnEvidence & { checks?: EvaluationCheck[] };
export type EvaluationDataset = { name: string; cases: EvaluationCase[] };

/** Agent 单版验收或发布版本对比。Skill 通过宿主 Agent 的固定绑定选择版本。 */
export type EvaluationTarget = { id: string; candidate: string } & (
  | { kind: "agent"; mode: "single" }
  | ({ baseline: string; mode?: never } & (
    | { kind: "agent" | "workflow" } | { kind: "skill"; skillId: string }
  ))
);
export type EvaluationInput = { name: string; target: EvaluationTarget; dataset: EvaluationDataset; samplesPerCase?: number; gatePolicy?: EvaluationGatePolicy };
/** Use a published regression set in place of uploading a dataset. */
export type RegressionEvaluationInput = Omit<EvaluationInput, "dataset"> & { regressionVersionId: string };
/** 复用来源记录的目标、基线和数据集，可更换候选版本与采样次数。 */
export type EvaluationRetestInput = { name: string; candidate?: string; samplesPerCase?: number };
export type EvaluationArm = {
  key: "control" | "baseline" | "candidate"; versionId: string; version: number; contentHash: string;
  skillVersion?: string; modelId?: string; outputMode?: AgentOutputMode;
};
export type EvaluationStatus = "queued" | "running" | "passed" | "failed" | "execution_error" | "scoring_error" | "cancelled";
export type EvaluationCheck = { path: string[]; passed: boolean; actual?: unknown; reason?: "missing" | "different" | "not_in_source" | "tool_count" };
/** failedTurn is the zero-based index of the turn that stopped the dialogue. */
export type EvaluationResult = {
  caseIndex: number; sampleIndex?: number; arm: EvaluationArm["key"]; runId: string; status: EvaluationStatus;
  runStatus?: WorkflowRunStatus; durationMs?: number; checks?: EvaluationCheck[]; toolCalls?: EvaluationToolCall[]; turns?: EvaluationTurnResult[]; failedTurn?: number; error?: string;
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
  gatePolicy?: EvaluationGatePolicy;
  dataset: EvaluationDataset; datasetHash: string; scorer: EvaluationScorer;
  arms: EvaluationArm[]; results: EvaluationResult[];
};

/** 可离线读取的评测报告，逐项标记源数据已清理或受导出大小上限约束。 */
export type EvaluationEvidence = {
  schemaVersion: 1;
  exportedAt: number;
  report: EvaluationReport;
  gate: EvaluationGateStatus;
  gateDecision: EvaluationGateDecision;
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
export function agentEvaluationVersionIssue(version: Pick<AgentVersion, "modelId" | "toolPolicy" | "skillPolicy">, fixtureTools = false) {
  if (!version.modelId?.trim()) return "需要显式指定模型";
  if (!fixtureTools && version.toolPolicy.allowedToolIds.length) return "此版本需要为每条评测用例提供工具夹具";
  if (version.skillPolicy.bindings.some(binding => !binding.version.trim() || binding.version === "latest")) return "所有 Skill 绑定都需要固定版本";
  return undefined;
}

/** Count conversational turns separately from the persisted number of sample runs. */
export function evaluationTurnsPerGroup(dataset: EvaluationDataset) {
  return dataset.cases.reduce((total, item) => total + 1 + (item.followUps?.length ?? 0), 0);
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
  if (kind === "workflow" && dataset.cases.some(item => item.followUps)) throw new TypeError("多轮评测仅支持 Agent 和 Skill。");
  if (kind === "workflow" && dataset.cases.some(item => item.toolFixtures !== undefined)) throw new TypeError("工具夹具与调用断言仅支持 Agent 和 Skill 评测。");
  const samples = body.samplesPerCase === undefined ? 1 : body.samplesPerCase;
  if (typeof samples !== "number" || !Number.isInteger(samples) || samples < 1 || samples > EVALUATION_SAMPLE_LIMIT) {
    throw new TypeError(`采样次数须为 1 至 ${EVALUATION_SAMPLE_LIMIT} 的整数。`);
  }
  const groups = parsedTarget.mode === "single" ? 1 : parsedTarget.kind === "skill" ? 3 : 2;
  if (groups * samples * evaluationTurnsPerGroup(dataset) > EVALUATION_RUN_LIMIT) throw new TypeError(`每批评测最多 ${EVALUATION_RUN_LIMIT} 轮模型对话。`);
  return { name: text(body.name, "实验名称", 80), target: parsedTarget, dataset, samplesPerCase: samples, gatePolicy: parseEvaluationGatePolicy(body.gatePolicy, parsedTarget) };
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
    const toolFixtures = item.toolFixtures === undefined ? undefined : parseEvaluationToolFixtures(item.toolFixtures);
    let followUps: EvaluationTurn[] | undefined;
    if (item.followUps !== undefined) {
      if (!Array.isArray(item.followUps)) throw new TypeError(`${name} 的追问需要数组。`);
      const scripted = item.followUps.map(record);
      const inputs = parseEvaluationFollowUps(scripted.map(turn => turn.inputs));
      followUps = scripted.map((turn, index) => parseEvaluationTurn({ ...turn, inputs: inputs[index] }, `${name} 第 ${index + 2} 轮`, toolFixtures, true));
    }
    const first = parseEvaluationTurn(item, name, toolFixtures, followUps !== undefined);
    if (followUps && [first, ...followUps].every(turn => !turn.assertions.length)) throw new TypeError(`${name} 的对话至少需要一条断言。`);
    return { name, ...first, ...(toolFixtures === undefined ? {} : { toolFixtures }), ...(followUps ? { followUps } : {}) };
  });
  return { name: text(dataset.name, "数据集名称", 80), cases };
}

function parseEvaluationTurn(item: Record<string, unknown>, name: string, toolFixtures: EvaluationToolFixture[] | undefined, optional: boolean): EvaluationTurn {
  const inputs = record(item.inputs);
  assertWorkflowInputBudget(inputs);
  const entries = item.assertions === undefined && optional ? [] : item.assertions;
  if (!Array.isArray(entries) || (!optional && !entries.length) || entries.length > 12) throw new TypeError(`${name} 需要 ${optional ? 0 : 1} 至 12 条断言。`);
  const assertions = entries.map((entry): EvaluationAssertion => {
    const assertion = record(entry);
    if (assertion.kind === "tool_call") {
      const { toolId, count, args } = assertion;
      if (!isEvaluationToolId(toolId) || !toolFixtures?.some(fixture => fixture.toolId === toolId)) throw new TypeError(`${name} 的工具调用断言需要同名工具夹具。`);
      if (typeof count !== "number" || !Number.isInteger(count) || count < 0 || count > EVALUATION_TOOL_TRACE_LIMIT || Object.hasOwn(assertion, "path")) {
        throw new TypeError(`${name} 的工具调用次数须为 0 至 ${EVALUATION_TOOL_TRACE_LIMIT} 的整数，且无需输出路径。`);
      }
      return { kind: "tool_call", toolId, count, ...(args === undefined ? {} : { args: record(args) }) };
    }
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
  return { inputs, assertions };
}

/** 只读自有字段，确定性判分，并限制报告里的实际值大小。 */
export function scoreEvaluationCase(item: EvaluationTurn, output: unknown, toolCalls?: readonly EvaluationToolCall[]): EvaluationCheck[] {
  return item.assertions.map(assertion => {
    if (assertion.kind === "tool_call") {
      if (toolCalls === undefined) throw new TypeError("缺少完整的工具调用记录。");
      const expectedArgs = assertion.args === undefined ? undefined : stableSerialize(assertion.args);
      const actual = toolCalls.filter(call => call.toolId === assertion.toolId && (expectedArgs === undefined || stableSerialize(call.args) === expectedArgs)).length;
      return { path: [assertion.toolId], passed: actual === assertion.count, actual,
        ...(actual === assertion.count ? {} : { reason: "tool_count" as const }) };
    }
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
