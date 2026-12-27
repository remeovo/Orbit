import { useState } from "react";
import type { EvaluationArm, EvaluationCase, EvaluationResult } from "@orbit/runtime-contracts";
import { AnimatedBadge } from "../../components/beui/components/motion/animated-badge";
import { Button } from "../../components/beui/components/motion/button/base";
import { Card, CardAction, CardContent, CardFooter, CardHeader, CardTitle } from "../../components/beui/components/motion/card";
import { WorkspaceDisclosure } from "../../components/controls/WorkspaceDisclosure";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { EvaluationAssertionEvidence } from "./EvaluationAssertionEvidence";
import { formatEvaluationJson } from "./evaluation-diff";
import { resultLabel, resultTones } from "./evaluation-labels";
import { EvaluationTextDiff } from "./EvaluationTextDiff";

/** Browse each run's actual turn output and assertions on a common conversation timeline. */
export function EvaluationDialogue({ item, arms, results, displayArm, onOpenRun }: {
  item: EvaluationCase; arms: EvaluationArm[]; results: EvaluationResult[];
  displayArm: (key: EvaluationArm["key"]) => string; onOpenRun: (result: EvaluationResult) => void;
}) {
  const [index, setIndex] = useState(0);
  const turns = [item, ...(item.followUps ?? [])];
  const input = turns[index];
  const versions = arms.map(arm => {
    const result = results.find(row => row.arm === arm.key);
    return { arm: arm.key, result, title: arm.key === "control" ? displayArm(arm.key) : `${displayArm(arm.key)} · v${arm.skillVersion ?? arm.version}`, turn: result?.turns?.[index] };
  });
  const baseline = versions.find(version => version.arm === "baseline");
  const candidate = versions.find(version => version.arm === "candidate");
  return <section aria-label="多轮对话对比" className="evaluation-comparison-body">
    <div className="grid gap-2">
      <label htmlFor="evaluation-dialogue-turn" className="text-sm font-medium">查看对话轮次</label>
      <WorkspaceSelect id="evaluation-dialogue-turn" value={index} onValueChange={value => setIndex(Number(value))}>
        {turns.map((_, i) => <option value={i} key={i}>第 {i + 1} 轮</option>)}
      </WorkspaceSelect>
    </div>
    <WorkspaceDisclosure label="本轮输入"><pre className="evaluation-diff-source">{formatEvaluationJson(input.inputs)}</pre></WorkspaceDisclosure>
    <div className={arms.length === 2 ? "evaluation-comparison-columns" : "grid gap-3"}>
      {versions.map(({ arm, title, result, turn }) => <section key={arm} aria-label={title} className="min-w-0">
        <Card size="compact">
          <CardHeader><CardTitle as="h3">{title}</CardTitle>
            {result && <CardAction><AnimatedBadge size="sm" status={resultTones[result.status]}>{resultLabel(result)}</AnimatedBadge></CardAction>}
          </CardHeader>
          <CardContent className="grid gap-3">
            {turn ? <>
              <pre className="evaluation-diff-source" aria-label="本轮回答">{formatEvaluationJson(turn.output)}</pre>
              {turn.toolCalls === null ? <p className="text-sm text-muted-foreground">本轮工具记录不完整。</p>
                : turn.toolCalls.length ? <WorkspaceDisclosure label={`本轮工具调用 · ${turn.toolCalls.length} 次`}>
                  <pre className="evaluation-diff-source">{formatEvaluationJson(turn.toolCalls)}</pre>
                </WorkspaceDisclosure> : <p className="text-xs text-muted-foreground">本轮未调用工具</p>}
              {turn.checks?.map((check, i) => <div key={i} className="evaluation-comparison-field" data-changed={!check.passed || undefined}>
                <div className="flex flex-wrap items-center justify-between gap-2"><code>{check.path.join(".") || "完整输出"}</code>
                  <AnimatedBadge size="sm" status={check.passed ? "success" : "danger"}>{check.passed ? "通过" : "失败"}</AnimatedBadge></div>
                <EvaluationAssertionEvidence assertion={input.assertions[i]} check={check} />
              </div>)}
            </> : <p className="text-sm text-muted-foreground">{result?.failedTurn === index ? `本轮执行失败 · ${result.error ?? "未知错误"}`
              : result?.failedTurn !== undefined && result.failedTurn < index ? "前一轮失败，本轮未执行。" : result?.error ?? "暂无本轮结果。"}</p>}
          </CardContent>
          {result?.runStatus && <CardFooter><Button size="sm" variant="outline" onClick={() => onOpenRun(result)}>查看运行</Button></CardFooter>}
        </Card>
      </section>)}
    </div>
    {baseline?.turn && candidate?.turn && <WorkspaceDisclosure label="本轮版本差异" key={index}>
      <EvaluationTextDiff label="本轮回答差异" beforeTitle={baseline.title} afterTitle={candidate.title}
        before={formatEvaluationJson(baseline.turn.output)} after={formatEvaluationJson(candidate.turn.output)} />
      {baseline.turn.toolCalls !== null && candidate.turn.toolCalls !== null && (baseline.turn.toolCalls.length > 0 || candidate.turn.toolCalls.length > 0) &&
        <EvaluationTextDiff label="本轮工具调用差异" beforeTitle={baseline.title} afterTitle={candidate.title}
          before={formatEvaluationJson(baseline.turn.toolCalls)} after={formatEvaluationJson(candidate.turn.toolCalls)} />}
    </WorkspaceDisclosure>}
  </section>;
}
