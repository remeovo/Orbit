import { useState } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { evaluationGate, type EvaluationReport, type EvaluationResult, type WorkflowRunCenterItem } from "@orbit/runtime-contracts";
import { AnimatedBadge, type AnimatedBadgeStatus } from "../../components/beui/components/motion/animated-badge";
import { Button } from "../../components/beui/components/motion/button/base";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "../../components/beui/components/motion/card";
import { Drawer } from "../../components/beui/components/motion/drawer";
import { Table, type TableColumn } from "../../components/beui/components/motion/table";
import { WorkspaceDisclosure } from "../../components/controls/WorkspaceDisclosure";
import { WorkflowRunCenterDetail } from "../workflow/runs/components/WorkflowRunCenterDetail";

const armNames = { control: "无 Skill", baseline: "基线", candidate: "候选" };
const labels = { queued: "排队", running: "运行中", passed: "通过", failed: "断言失败", execution_error: "执行异常", scoring_error: "评分异常", cancelled: "已取消" };
const tones: Record<EvaluationResult["status"], AnimatedBadgeStatus> = {
  queued: "neutral", running: "loading", passed: "success", failed: "danger", execution_error: "warning", scoring_error: "warning", cancelled: "neutral",
};
const gates = { pending: "评测进行中", passed: "未检出退步", blocked: "检出回归", inconclusive: "结果待确认" };
function resultLabel(result: EvaluationResult) {
  if (result.status === "failed" && !result.checks?.length) return "输出契约不符";
  return labels[result.status];
}

const gateTones = { pending: "loading", passed: "success", blocked: "danger", inconclusive: "warning" } as const;
type CaseRow = { item: EvaluationReport["dataset"]["cases"][number]; results: EvaluationResult[]; regression: boolean; priority: number };

/** 用例对照、断言证据与原始运行详情。 */
export function EvaluationReportView({ report }: { report: EvaluationReport }) {
  const [run, setRun] = useState<WorkflowRunCenterItem>();
  const [caseName, setCaseName] = useState<string>();
  const gate = evaluationGate(report);
  const single = report.target.mode === "single";
  const displayArm = (key: EvaluationResult["arm"]) => single ? "验收版本" : armNames[key];
  const gateLabel = single && gate === "passed" ? "验收通过" : single && gate === "blocked" ? "验收未通过" : gates[gate];
  const rows: CaseRow[] = report.dataset.cases.map((item, index) => {
    const results = report.results.filter(result => result.caseIndex === index);
    const regression = results.some(result => result.arm === "baseline" && result.status === "passed")
      && results.some(result => result.arm === "candidate" && result.status === "failed");
    const failed = single && results.some(result => result.status === "failed");
    const interrupted = single && results.some(result => result.status === "execution_error" || result.status === "scoring_error" || result.status === "cancelled");
    return { item, results, regression, priority: regression || failed ? 2 : interrupted ? 1 : 0 };
  }).sort((left, right) => right.priority - left.priority);
  const selected = rows.find(row => row.item.name === caseName);
  const columns: TableColumn<CaseRow>[] = [
    { key: "case", header: "用例", width: single ? "60%" : "28%", cell: ({ item, regression }) => <div className="grid justify-items-start gap-1">
      <Button size="sm" variant="ghost" className="max-w-full justify-start truncate" onClick={() => setCaseName(item.name)}>{item.name}</Button>
      {regression && <span className="px-2 text-xs text-destructive">候选退步</span>}
    </div> },
    ...report.arms.map(arm => ({ key: arm.key, header: single ? "验收结果" : armNames[arm.key], width: single ? "40%" : report.arms.length === 3 ? "24%" : "36%", cell: ({ results }: CaseRow) => {
      const result = results.find(item => item.arm === arm.key);
      return result && <div className="grid justify-items-start gap-1">
        <AnimatedBadge size="sm" status={tones[result.status]}>{resultLabel(result)}</AnimatedBadge>
        {result.durationMs !== undefined && <span className="px-1 text-xs text-muted-foreground tabular-nums">{(result.durationMs / 1_000).toFixed(2)} s</span>}
      </div>;
    } })),
  ];

  function open(result: EvaluationResult, name: string) {
    setRun({ id: result.runId, workflowId: report.target.id, workflowName: `${name} · ${displayArm(result.arm)}`,
      mode: report.target.kind === "workflow" ? "production" : "draft", status: result.runStatus ?? "queued", version: null, createdAt: report.createdAt });
  }

  return <section className="evaluation-report" aria-label="评测报告">
    <Card size="compact">
      <CardHeader><CardTitle as="h2">{report.name}</CardTitle><CardDescription>{report.datasetName} · {report.dataset.cases.length} 条用例</CardDescription>
        <CardAction><AnimatedBadge size="sm" status={gateTones[gate]}>{gateLabel}</AnimatedBadge></CardAction>
      </CardHeader>
      <CardContent className="evaluation-scoreboard" style={{ gridTemplateColumns: `repeat(${report.arms.length}, minmax(0, 1fr))` }}>
        {report.arms.map(arm => {
          const results = report.results.filter(result => result.arm === arm.key);
          const passed = results.filter(result => result.status === "passed").length;
          const failed = results.filter(result => result.status === "failed").length;
          const scored = passed + failed;
          const completed = results.filter(result => result.status !== "queued" && result.status !== "running").length;
          return <Card key={arm.key} size="compact" variant="muted">
            <CardContent className="grid gap-1">
              <span className="text-xs text-muted-foreground">{displayArm(arm.key)}{arm.key === "control" ? "" : ` · v${arm.skillVersion ?? arm.version}`}</span>
              <strong className="text-xl tabular-nums">{passed}<small className="text-xs font-normal text-muted-foreground"> / {single ? results.length : scored} 通过</small></strong>
              <span className="text-xs text-muted-foreground">{single
                ? `${failed} 条质量失败 · ${completed - scored} 条未评分 · ${results.length - completed} 条待运行或运行中`
                : `${completed} / ${results.length} 已完成`}</span>
              {single && arm.modelId && <span className="break-all text-xs text-muted-foreground">{arm.modelId} · {arm.outputMode === "native" ? "Mastra 结构化" : "提示词与结果校验"}</span>}
            </CardContent>
          </Card>;
        })}
      </CardContent>
    </Card>
    <section aria-label={single ? "逐例验收结果" : "逐例版本对比"}>
      <Table className="rounded-xl" data={rows} columns={columns} getRowId={row => row.item.name} rowHeight={64}
        minColumnWidth={110} height={Math.min(388, (rows.length + 1) * 64 + 1)} />
    </section>
    <WorkspaceDisclosure label="数据集与版本记录"><p>评分规则 <code>{report.scorer}</code></p><p>数据集 <code>{report.datasetHash}</code></p>
      {report.arms.map(arm => <p key={arm.key}>{displayArm(arm.key)} <code>{arm.versionId}</code> <code>{arm.contentHash}</code></p>)}
      <pre>{JSON.stringify(report.dataset, null, 2)}</pre></WorkspaceDisclosure>
    {selected && !run && <Drawer open onOpenChange={open => { if (!open) setCaseName(undefined); }}
      ariaLabel="用例详情" labels={{ close: "关闭用例详情" }} className="orbit-detail-drawer">
      <header className="orbit-drawer-header"><h2>{selected.item.name}</h2>
        <Button variant="ghost" size="icon" aria-label="关闭用例详情" onClick={() => setCaseName(undefined)}><X size={18} aria-hidden="true" /></Button>
      </header>
      <div className="orbit-drawer-body grid content-start gap-3" data-drawer-no-drag>
        <WorkspaceDisclosure label="用例输入"><pre>{JSON.stringify(selected.item.inputs, null, 2)}</pre></WorkspaceDisclosure>
        {selected.results.map(result => <Card size="compact" key={result.arm}>
          <CardHeader><CardTitle as="h3">{displayArm(result.arm)}</CardTitle>
            <CardAction><AnimatedBadge size="sm" status={tones[result.status]}>{resultLabel(result)}</AnimatedBadge></CardAction>
          </CardHeader>
          {(result.error || result.checks?.length) && <CardContent className="grid gap-2">
            {result.error === "WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID" && <p>模型返回的内容不符合发布版本的输出格式。打开「查看运行」可定位缺失或类型不匹配的字段。</p>}
            {result.error && <code className="break-all">{result.error}</code>}
            {Boolean(result.checks?.length) && <p className="text-sm text-muted-foreground">{result.checks?.filter(check => check.passed).length} / {result.checks?.length} 条断言通过</p>}
            {result.checks?.flatMap((check, index) => check.passed ? [] : [<div key={index}>
              <code>{check.path.join(".") || "完整输出"}</code>
              {selected.item.assertions[index]?.kind === "equals" && <p>预期 {JSON.stringify(selected.item.assertions[index].expected)}</p>}
              {check.reason === "not_in_source" && <p>引文未在原文中出现</p>}
              <p>{check.actual === undefined ? "缺少字段" : `实际 ${JSON.stringify(check.actual)}`}</p>
            </div>])}
          </CardContent>}
          {(result.runStatus || result.status === "passed" || result.status === "failed" || result.status === "scoring_error") && <CardFooter>
            <Button size="sm" variant="outline" onClick={() => open(result, selected.item.name)}>查看运行 <ArrowUpRight size={13} aria-hidden="true" /></Button>
          </CardFooter>}
        </Card>)}
      </div>
    </Drawer>}
    {run && <WorkflowRunCenterDetail key={run.id} item={run} onClose={() => setRun(undefined)} onChanged={() => undefined} readOnly />}
  </section>;
}
