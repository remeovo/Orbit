import { useEffect, useState } from "react";
import { ArrowUpRight, GitCompare, Repeat2, X } from "lucide-react";
import { evaluationCaseChange, evaluationGateDecision, evaluationMetrics, summarizeEvaluationSamples, type EvaluationCaseSource, type EvaluationReport, type EvaluationResult, type ModelConnectionCatalog, type RegressionSetVersionRef, type WorkflowRunCenterItem } from "@orbit/runtime-contracts";
import { AnimatedBadge } from "../../components/beui/components/motion/animated-badge";
import { Button } from "../../components/beui/components/motion/button/base";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "../../components/beui/components/motion/card";
import { Drawer } from "../../components/beui/components/motion/drawer";
import { Table, type TableColumn } from "../../components/beui/components/motion/table";
import { WorkspaceDisclosure } from "../../components/controls/WorkspaceDisclosure";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { WorkflowRunCenterDetail } from "../workflow/runs/components/WorkflowRunCenterDetail";

import { fetchModelConnections } from "../../api/model-connections";
import { EvaluationAssertionEvidence } from "./EvaluationAssertionEvidence";
import { EvaluationCaptureCase } from "./EvaluationCaptureCase";
import { EvaluationDialogue } from "./EvaluationDialogue";
import { EvaluationComparison } from "./EvaluationComparison";
import { EvaluationGateDetails } from "./EvaluationGateDetails";
import { EvaluationExportButton } from "./EvaluationExportButton";
import { EvaluationConfigurationDiff } from "./EvaluationConfigurationDiff";
import { EvaluationRunDiffDetails } from "./EvaluationRunDiff";
import { armNames, evaluationModelLabel, resultLabel, resultTones } from "./evaluation-labels";

const gates = { pending: "评测进行中", passed: "未检出退步", blocked: "检出回归", inconclusive: "结果待确认" };
const gateTones = { pending: "loading", passed: "success", blocked: "danger", inconclusive: "warning" } as const;
type CaseRow = { item: EvaluationReport["dataset"]["cases"][number]; results: EvaluationResult[]; regression: boolean; improved: boolean; priority: number };

/** 用例对照、断言证据与原始运行详情。 */
export function EvaluationReportView({ report, onRetest, onOpenReport, onOpenSet, sourceCase }: {
  report: EvaluationReport; onRetest: () => void; onOpenReport: (id: string) => void;
  onOpenSet: (id: string, version?: RegressionSetVersionRef) => void; sourceCase?: EvaluationCaseSource;
}) {
  const [run, setRun] = useState<WorkflowRunCenterItem>();
  const [caseName, setCaseName] = useState(sourceCase ? report.dataset.cases[sourceCase.caseIndex]?.name : undefined);
  const [sampleIndex, setSampleIndex] = useState(sourceCase?.sampleIndex ?? 0);
  const [showConfiguration, setShowConfiguration] = useState(false);
  const [catalog, setCatalog] = useState<ModelConnectionCatalog>();
  const decision = evaluationGateDecision(report);
  const { gate, policy } = decision;
  const sourceId = report.sourceEvaluationId;
  const regressionVersion = report.regressionVersion;
  const samplesPerCase = report.samplesPerCase ?? 1;
  const metrics = evaluationMetrics(report);
  const single = report.target.mode === "single";
  const agent = report.target.kind === "agent";
  const compareAgent = agent && !single;
  const baseline = report.arms.find(arm => arm.key === "baseline");
  const candidate = report.arms.find(arm => arm.key === "candidate");
  const hasModelReference = agent && report.arms.some(arm => arm.modelId?.startsWith("connection:"));
  useEffect(() => {
    if (!hasModelReference) return;
    let current = true;
    void fetchModelConnections().then(value => { if (current) setCatalog(value); }, () => {
      // 历史报告仍可用固定模型引用追溯，目录不可用时不影响评测证据。
    });
    return () => { current = false; };
  }, [hasModelReference]);
  const displayArm = (key: EvaluationResult["arm"]) => single ? "验收版本" : armNames[key];
  const customizedComparison = !single && (policy.minCandidatePassPercent !== undefined || policy.maxCaseDropPoints !== 0);
  const gateLabel = single && gate === "passed" ? "验收通过" : single && gate === "blocked" ? "验收未通过"
    : customizedComparison && gate === "passed" ? "门禁通过" : customizedComparison && gate === "blocked" ? "门禁未通过" : gates[gate];
  const rows: CaseRow[] = report.dataset.cases.map((item, index) => {
    const results = report.results.filter(result => result.caseIndex === index);
    const change = evaluationCaseChange(results, samplesPerCase);
    const regression = change === "regressed";
    const improved = change === "improved";
    const failed = single && results.some(result => result.status === "failed");
    const interrupted = single && results.some(result => result.status === "execution_error" || result.status === "scoring_error" || result.status === "cancelled");
    return { item, results, regression, improved, priority: regression || failed ? 2 : interrupted || improved ? 1 : 0 };
  }).sort((left, right) => right.priority - left.priority);
  const selected = rows.find(row => row.item.name === caseName) ?? (compareAgent ? rows[0] : undefined);
  const sampleResults = selected?.results.filter(result => (result.sampleIndex ?? 0) === sampleIndex) ?? [];
  const failedSample = sampleResults.find(result => result.arm === "candidate" && result.status === "failed");
  const capture = failedSample && <EvaluationCaptureCase key={failedSample.runId} evaluationId={report.id} runId={failedSample.runId} onOpenSet={onOpenSet} />;
  const samplePicker = samplesPerCase > 1 && <div className="grid gap-2">
    <label htmlFor="evaluation-report-sample" className="text-sm font-medium">查看采样</label>
    <WorkspaceSelect id="evaluation-report-sample" value={sampleIndex} onValueChange={value => setSampleIndex(Number(value))}>
      {Array.from({ length: samplesPerCase }, (_, index) => <option key={index} value={index}>第 {index + 1} 次</option>)}
    </WorkspaceSelect>
  </div>;
  const columns: TableColumn<CaseRow>[] = [
    { key: "case", header: "用例", width: single ? "60%" : "28%", cell: ({ item, regression, improved }) => <div className="grid justify-items-start gap-1">
      <Button size="sm" variant="ghost" className="max-w-full justify-start truncate" onClick={() => { setCaseName(item.name); setSampleIndex(0); }}>{item.name}</Button>
      {regression && <span className="px-2 text-xs text-destructive">候选退步</span>}
      {improved && <span className="px-2 text-xs text-muted-foreground">候选通过</span>}
    </div> },
    ...report.arms.map(arm => ({ key: arm.key, header: single ? "验收结果" : armNames[arm.key], width: single ? "40%" : report.arms.length === 3 ? "24%" : "36%", cell: ({ results }: CaseRow) => {
      const group = results.filter(item => item.arm === arm.key);
      const result = group[0];
      if (samplesPerCase > 1) {
        const summary = summarizeEvaluationSamples(group);
        return <span className="text-xs tabular-nums">{summary.passed}/{summary.total} 通过 · {summary.completed}/{summary.total} 结束</span>;
      }
      return result && <div className="grid justify-items-start gap-1">
        <AnimatedBadge size="sm" status={resultTones[result.status]}>{resultLabel(result)}</AnimatedBadge>
        {result.durationMs !== undefined && <span className="px-1 text-xs text-muted-foreground tabular-nums">{(result.durationMs / 1_000).toFixed(2)} s</span>}
      </div>;
    } })),
  ];

  function open(result: EvaluationResult, name: string) {
    setRun({ id: result.runId, workflowId: report.target.id, workflowName: `${name} · ${displayArm(result.arm)}`,
      mode: report.target.kind === "workflow" ? "production" : "draft", status: result.runStatus ?? "queued", version: null, createdAt: report.createdAt });
  }

  const dialogue = selected?.item.followUps && <EvaluationDialogue key={selected.item.name} item={selected.item} arms={report.arms}
    results={sampleResults} displayArm={displayArm} onOpenRun={result => open(result, selected.item.name)} />;

  return <section className="evaluation-report" aria-label="评测报告">
    <Card size="compact">
      <CardHeader><CardTitle as="h2">{report.name}</CardTitle><CardDescription>{report.datasetName} · {report.dataset.cases.length} 条用例</CardDescription>
        <CardAction><AnimatedBadge size="sm" status={gateTones[gate]}>{gateLabel}</AnimatedBadge></CardAction>
      </CardHeader>
      <CardContent className="evaluation-scoreboard" style={{ gridTemplateColumns: `repeat(${report.arms.length}, minmax(0, 1fr))` }}>
        {report.arms.map(arm => {
          const summary = metrics.find(item => item.arm === arm.key)!;
          const { passed, failed, completed, total, duration, passRate, unscored } = summary;
          const scored = passed + failed;
          return <Card key={arm.key} size="compact" variant="muted">
            <CardContent className="grid gap-1">
              <span className="text-xs text-muted-foreground">{displayArm(arm.key)}{arm.key === "control" ? "" : ` · v${arm.skillVersion ?? arm.version}`}</span>
              <strong className="text-xl tabular-nums">{passed}<small className="text-xs font-normal text-muted-foreground"> / {single ? total : scored} 通过</small></strong>
              <span className="text-xs text-muted-foreground">{single
                ? `${failed} 条质量失败 · ${unscored} 条未评分 · ${total - completed} 条待运行或运行中`
                : `${completed} / ${total} 已完成`}</span>
              {samplesPerCase > 1 && <span className="text-xs text-muted-foreground tabular-nums">
                {passRate !== null && `通过率 ${(passRate * 100).toFixed(1)}% · `}{scored}/{total} 已评分
                {duration && ` · P50 ${duration.p50} ms · P95 ${duration.p95} ms（${duration.samples} 次计时）`}
              </span>}
              {agent && arm.modelId && <span className="break-all text-xs text-muted-foreground">{evaluationModelLabel(arm, catalog)} · {arm.outputMode === "native" ? "Mastra 结构化" : "提示词与结果校验"}</span>}
            </CardContent>
          </Card>;
        })}
      </CardContent>
      <CardFooter className="grid gap-3">
        <EvaluationGateDetails decision={decision} cases={report.dataset.cases} />
        <div className="flex flex-wrap items-start gap-2">
          {report.completed === report.total && <Button size="sm" variant="outline" onClick={onRetest}>
            <Repeat2 size={15} aria-hidden="true" />发起复测
          </Button>}
          <EvaluationExportButton id={report.id} />
          {baseline && candidate && <Button size="sm" variant="outline" aria-expanded={showConfiguration}
            onClick={() => setShowConfiguration(value => !value)}><GitCompare size={15} aria-hidden="true" />配置差异</Button>}
          {regressionVersion && <Button size="sm" variant="ghost" onClick={() => onOpenSet(regressionVersion.setId, regressionVersion)}>
            {regressionVersion.name} · v{regressionVersion.version}
          </Button>}
          {sourceId && <Button size="sm" variant="ghost" onClick={() => onOpenReport(sourceId)}>查看来源评测</Button>}
        </div>
        {baseline && candidate && showConfiguration && <EvaluationConfigurationDiff kind={report.target.kind} id={report.target.id} baseline={baseline} candidate={candidate} />}
      </CardFooter>
    </Card>
    {compareAgent && selected ? <div className="evaluation-detail-layout">
      <Card size="compact" className="self-start">
        <CardHeader><CardTitle as="h3">用例</CardTitle></CardHeader>
        <CardContent><nav className="evaluation-case-list" aria-label="用例列表">
          {rows.map(row => <Button key={row.item.name} type="button" size="sm" variant={selected === row ? "outline" : "ghost"}
            aria-current={selected === row ? "true" : undefined} onClick={() => { setCaseName(row.item.name); setSampleIndex(0); }}
            className="h-auto w-full justify-start px-2 py-2">
            <span className="grid min-w-0 text-left">
              <span className="whitespace-normal break-words">{row.item.name}</span>
              <span className="whitespace-normal text-xs text-muted-foreground">{row.regression ? "候选退步" : row.improved ? "候选提升" : samplesPerCase > 1 ? `${row.results.filter(result => result.status !== "queued" && result.status !== "running").length}/${row.results.length} 已结束` : row.results.map(resultLabel).join(" → ")}</span>
              {samplesPerCase > 1 && row.results.some(result => result.arm === "candidate" && result.status === "failed") &&
                <span className="text-xs text-destructive">候选有失败样本</span>}
            </span>
          </Button>)}
        </nav></CardContent>
      </Card>
      <div className="grid min-w-0 content-start gap-3">{samplePicker}
        {capture}
        {dialogue ?? <EvaluationComparison item={selected.item} arms={report.arms}
          results={sampleResults} catalog={catalog} onOpenRun={result => open(result, selected.item.name)} />}
      </div>
    </div> : <section aria-label={single ? "逐例验收结果" : "逐例版本对比"}>
      <Table className="rounded-xl" data={rows} columns={columns} getRowId={row => row.item.name} rowHeight={64}
        minColumnWidth={110} height={Math.min(388, (rows.length + 1) * 64 + 1)} />
    </section>}
    <WorkspaceDisclosure label="数据集与版本记录"><p>评分规则 <code>{report.scorer}</code></p><p>数据集 <code>{report.datasetHash}</code></p>
      {report.arms.map(arm => <p key={arm.key}>{displayArm(arm.key)} <code>{arm.versionId}</code> <code>{arm.contentHash}</code>{arm.modelId && <> · <code>{arm.modelId}</code></>}</p>)}
      <pre>{JSON.stringify(report.dataset, null, 2)}</pre></WorkspaceDisclosure>
    {selected && !run && !compareAgent && <Drawer open onOpenChange={open => { if (!open) setCaseName(undefined); }}
      ariaLabel="用例详情" labels={{ close: "关闭用例详情" }} className="orbit-detail-drawer">
      <header className="orbit-drawer-header"><h2>{selected.item.name}</h2>
        <Button variant="ghost" size="icon" aria-label="关闭用例详情" onClick={() => setCaseName(undefined)}><X size={18} aria-hidden="true" /></Button>
      </header>
      <div className="orbit-drawer-body grid content-start gap-3" data-drawer-no-drag>
        {samplePicker}
        {dialogue ?? <>
        <WorkspaceDisclosure label="用例输入"><pre>{JSON.stringify(selected.item.inputs, null, 2)}</pre></WorkspaceDisclosure>
        {baseline && candidate && <EvaluationRunDiffDetails key={selected.item.name} kind={report.target.kind} arms={report.arms} results={sampleResults} />}
        {sampleResults.map(result => <Card size="compact" key={result.arm}>
          <CardHeader><CardTitle as="h3">{displayArm(result.arm)}</CardTitle>
            <CardAction><AnimatedBadge size="sm" status={resultTones[result.status]}>{resultLabel(result)}</AnimatedBadge></CardAction>
          </CardHeader>
          {(result.error || result.checks?.length) && <CardContent className="grid gap-2">
            {result.error === "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID" && <p>模型返回的内容不符合发布版本的输出格式。打开「查看运行」可定位缺失或类型不匹配的字段。</p>}
            {result.error === "EVALUATION_TOOL_TRACE_UNAVAILABLE" && <p>工具调用记录缺失或超出上限，本次未评分。</p>}
            {result.error && <code className="break-all">{result.error}</code>}
            {Boolean(result.checks?.length) && <p className="text-sm text-muted-foreground">{result.checks?.filter(check => check.passed).length} / {result.checks?.length} 条断言通过</p>}
            {result.checks?.flatMap((check, index) => check.passed && selected.item.assertions[index]?.kind !== "tool_call" ? [] : [<div key={index}>
              <code>{check.path.join(".") || "完整输出"}</code>
              <EvaluationAssertionEvidence assertion={selected.item.assertions[index]} check={check} />
              {check.reason === "not_in_source" && <p>引文未在原文中出现</p>}
            </div>])}
          </CardContent>}
          {result.toolCalls !== undefined && <CardContent><WorkspaceDisclosure label="工具调用记录">
            <pre className="evaluation-diff-source">{JSON.stringify(result.toolCalls, null, 2)}</pre>
          </WorkspaceDisclosure></CardContent>}
          {(result.runStatus || result.status === "passed" || result.status === "failed" || result.status === "scoring_error") && <CardFooter>
            <Button size="sm" variant="outline" onClick={() => open(result, selected.item.name)}>查看运行 <ArrowUpRight size={13} aria-hidden="true" /></Button>
          </CardFooter>}
        </Card>)}
        </>}
        {capture}
      </div>
    </Drawer>}
    {run && <WorkflowRunCenterDetail key={run.id} item={run} onClose={() => setRun(undefined)} onChanged={() => undefined} readOnly />}
  </section>;
}
