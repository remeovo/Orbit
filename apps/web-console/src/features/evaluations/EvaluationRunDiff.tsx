import { useState } from "react";
import type { EvaluationArm, EvaluationResult, EvaluationTarget } from "@orbit/runtime-contracts";
import { AnimatedBadge } from "../../components/beui/components/motion/animated-badge";
import { Button } from "../../components/beui/components/motion/button/base";
import { Card, CardContent } from "../../components/beui/components/motion/card";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { WorkspaceDisclosure } from "../../components/controls/WorkspaceDisclosure";
import { EvaluationTextDiff } from "./EvaluationTextDiff";
import { formatEvaluationJson } from "./evaluation-diff";
import { resultLabel, resultTones } from "./evaluation-labels";
import { useEvaluationOutput } from "./useEvaluationOutput";

type Output = ReturnType<typeof useEvaluationOutput>;
type PairProps = { arms: EvaluationArm[]; results: EvaluationResult[] };
const armKeys = ["baseline", "candidate"] as const;

/** 复用同一用例的运行快照对比输出，并列出评测状态和耗时。 */
export function EvaluationRunDiff({ arms, results, before, after }: PairProps & { before: Output; after: Output }) {
  const [baseline, candidate] = armKeys.map(key => results.find(result => result.arm === key));
  const [beforeTitle, afterTitle] = armKeys.map((key, index) => {
    const arm = arms.find(item => item.key === key);
    const label = index === 0 ? "基线" : "候选";
    return arm ? `${label} · v${arm.skillVersion ?? arm.version}` : label;
  });
  const delta = baseline?.durationMs !== undefined && candidate?.durationMs !== undefined ? candidate.durationMs - baseline.durationMs : undefined;
  const pair = [{ title: beforeTitle, result: baseline, output: before }, { title: afterTitle, result: candidate, output: after }];
  return <div className="grid gap-3">
    <div className="evaluation-diff-metrics">
      {pair.map(({ title, result }) => <Card key={title} size="compact" variant="muted">
        <CardContent className="grid gap-2">
          <h4 className="text-sm font-medium">{title}</h4>
          {result && <div className="flex flex-wrap items-center gap-2">
            <AnimatedBadge size="sm" status={resultTones[result.status]}>{resultLabel(result)}</AnimatedBadge>
            {result.durationMs !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{result.durationMs} ms</span>}
            {result.checks && <span className="text-xs text-muted-foreground">{result.checks.filter(check => check.passed).length} / {result.checks.length} 条断言通过</span>}
          </div>}
          {result?.error && <code className="text-xs">{result.error}</code>}
        </CardContent>
      </Card>)}
    </div>
    {delta !== undefined && <p className="text-xs text-muted-foreground tabular-nums">单次运行耗时差 {delta > 0 ? "+" : ""}{delta} ms（候选 − 基线）</p>}
    {baseline?.toolCalls !== undefined && candidate?.toolCalls !== undefined && <EvaluationTextDiff label="工具调用差异" beforeTitle={beforeTitle} afterTitle={afterTitle}
      before={formatEvaluationJson(baseline.toolCalls)} after={formatEvaluationJson(candidate.toolCalls)} />}
    {pair.map(({ title, result }) => result?.toolCalls !== undefined && (baseline?.toolCalls === undefined || candidate?.toolCalls === undefined) &&
      <WorkspaceDisclosure key={title} label={`${title} 工具调用记录`}><pre className="evaluation-diff-source">{formatEvaluationJson(result.toolCalls)}</pre></WorkspaceDisclosure>)}
    {pair.map(({ title, output }) => output.error && <ErrorNotice key={title} message={`${title} · ${output.error}`} onRetry={output.onRetry} />)}
    {before.loading || after.loading ? <p role="status" className="text-sm text-muted-foreground">正在读取两次运行的输出…</p>
      : before.json && after.json ? <EvaluationTextDiff label="输出 JSON 差异" beforeTitle={beforeTitle} afterTitle={afterTitle}
        before={formatEvaluationJson(before.json)} after={formatEvaluationJson(after.json)} />
      : before.raw !== undefined && after.raw !== undefined ? <>
        {(before.truncated || after.truncated) && <p className="text-sm text-muted-foreground">模型原文已截断，以下为已保留部分的差异。</p>}
        <EvaluationTextDiff label="模型原文差异" beforeTitle={beforeTitle} afterTitle={afterTitle} before={before.raw} after={after.raw} />
      </> : <>
        <p className="text-sm text-muted-foreground">需要两侧都有同类输出才能逐行对比。</p>
        {pair.map(({ title, output }) => (output.json || output.raw) && <WorkspaceDisclosure key={title}
          label={`${title} ${output.json ? "结果 JSON" : "模型原文"}${output.truncated ? "（已截断）" : ""}`}>
          <pre className="evaluation-diff-source">{output.json ? formatEvaluationJson(output.json) : output.raw}</pre>
        </WorkspaceDisclosure>)}
      </>}
  </div>;
}

function SavedRunDiff({ arms, results, kind }: PairProps & { kind: EvaluationTarget["kind"] }) {
  const before = useEvaluationOutput(results.find(result => result.arm === "baseline"), kind);
  const after = useEvaluationOutput(results.find(result => result.arm === "candidate"), kind);
  return <EvaluationRunDiff arms={arms} results={results} before={before} after={after} />;
}

/** Skill 和 Workflow 从用例详情按需读取基线与候选的输出。 */
export function EvaluationRunDiffDetails(props: PairProps & { kind: EvaluationTarget["kind"] }) {
  const [open, setOpen] = useState(false);
  return <div className="grid gap-3">
    <Button size="sm" variant="outline" className="justify-self-start" aria-expanded={open} onClick={() => setOpen(value => !value)}>运行差异</Button>
    {open && <SavedRunDiff {...props} />}
  </div>;
}
