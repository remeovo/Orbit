import { useState, type CSSProperties, type ReactNode } from "react";
import { ArrowUpRight, X } from "lucide-react";
import type { EvaluationArm, EvaluationCase, EvaluationResult, ModelConnectionCatalog } from "@orbit/runtime-contracts";
import { stableSerialize } from "@orbit/workflow-core";
import { AnimatedBadge } from "../../components/beui/components/motion/animated-badge";
import { Button } from "../../components/beui/components/motion/button/base";
import { Card, CardAction, CardContent, CardFooter, CardHeader, CardTitle } from "../../components/beui/components/motion/card";
import { CopyButton } from "../../components/beui/components/motion/copy-button";
import { Drawer } from "../../components/beui/components/motion/drawer";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/beui/components/motion/tabs";
import { WorkspaceDisclosure } from "../../components/controls/WorkspaceDisclosure";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { armNames, evaluationModelLabel, resultLabel, resultTones } from "./evaluation-labels";
import { useEvaluationOutput } from "./useEvaluationOutput";

const views = { answer: "回答对比", json: "原始 JSON", assertions: "断言" };
type View = keyof typeof views;

/** 同一用例的两个固定版本共用视图切换和字段排序。 */
export function EvaluationComparison({ item, arms, results, catalog, onClose, onOpenRun }: {
  item: EvaluationCase;
  arms: EvaluationArm[];
  results: EvaluationResult[];
  catalog?: ModelConnectionCatalog;
  onClose: () => void;
  onOpenRun: (result: EvaluationResult) => void;
}) {
  const [view, setView] = useState<View>("answer");
  const baseline = results.find(result => result.arm === "baseline");
  const candidate = results.find(result => result.arm === "candidate");
  const before = useEvaluationOutput(baseline);
  const after = useEvaluationOutput(candidate);
  const fields = [...new Set([...Object.keys(before.json ?? {}), ...Object.keys(after.json ?? {})])];
  const changed = new Set(fields.filter(key => before.json && after.json
    && stableSerialize({ value: Object.hasOwn(before.json, key) ? before.json[key] : undefined })
      !== stableSerialize({ value: Object.hasOwn(after.json, key) ? after.json[key] : undefined })));
  const alignFields = view === "answer" && Boolean(before.json && after.json && fields.length);

  return <Drawer open onOpenChange={open => { if (!open) onClose(); }} ariaLabel="用例详情"
    labels={{ close: "关闭用例详情" }} className="orbit-detail-drawer evaluation-comparison-drawer">
    <header className="orbit-drawer-header"><h2>{item.name}</h2>
      <Button variant="ghost" size="icon" aria-label="关闭用例详情" onClick={onClose}><X size={18} aria-hidden="true" /></Button>
    </header>
    <div className="orbit-drawer-body evaluation-comparison-body" data-drawer-no-drag>
      <WorkspaceDisclosure label="用例输入"><pre>{JSON.stringify(item.inputs, null, 2)}</pre></WorkspaceDisclosure>
      <Tabs value={view} onValueChange={setView} variant="segment">
        <TabsList aria-label="对比内容">
          <TabsTrigger value="answer">{views.answer}</TabsTrigger><TabsTrigger value="json">{views.json}</TabsTrigger><TabsTrigger value="assertions">{views.assertions}</TabsTrigger>
        </TabsList>
        {(["answer", "json", "assertions"] as const).map(tab => <TabsContent value={tab} key={tab}>
          {view === tab && <>
            {view !== "assertions" && before.json && after.json && <p className="evaluation-comparison-summary text-sm text-muted-foreground">
              {changed.size ? `${changed.size} 个字段有变化` : "两个版本的回答一致"}
            </p>}
            <div className="evaluation-comparison-columns" data-align-fields={alignFields || undefined}
              style={{ "--evaluation-rows": fields.length + 2 } as CSSProperties}>
              {arms.map(arm => {
                const result = arm.key === "baseline" ? baseline : candidate;
                const output = arm.key === "baseline" ? before : after;
                const title = `${armNames[arm.key]} · v${arm.version}`;
                const model = evaluationModelLabel(arm, catalog);
                const json = output.json;
                let content: ReactNode;
                if (view === "assertions") {
                  content = result?.checks?.length ? <>
                    <p className="text-sm text-muted-foreground">{result.checks.filter(check => check.passed).length} / {result.checks.length} 条断言通过</p>
                    {result.checks.map((check, index) => <div key={index} className="evaluation-comparison-field" data-changed={!check.passed || undefined}>
                      <div className="flex flex-wrap items-center justify-between gap-2"><code>{check.path.join(".") || "完整输出"}</code>
                        <AnimatedBadge size="sm" status={check.passed ? "success" : "danger"}>{check.passed ? "通过" : "失败"}</AnimatedBadge></div>
                      {item.assertions[index]?.kind === "equals" && <p>预期 {JSON.stringify(item.assertions[index].expected)}</p>}
                      {item.assertions[index]?.kind === "quote" && <p>预期逐字引用 {item.assertions[index].input}</p>}
                      <p>{check.actual === undefined ? "缺少字段" : `实际 ${JSON.stringify(check.actual)}`}</p>
                    </div>)}
                  </> : <p className="text-sm text-muted-foreground">{result?.error ?? "暂无断言结果。"}</p>;
                } else if (output.loading) content = <p role="status">正在读取回答…</p>;
                else if (json && view === "json") {
                  const text = JSON.stringify(json, null, 2);
                  const entries = Object.entries(json);
                  content = <><div className="flex justify-end"><CopyButton showLabel value={text} labels={{ copy: "复制 JSON", copied: "已复制" }} /></div>
                    <pre aria-label="结果 JSON">{entries.length ? <>{"{\n"}{entries.map(([key, value], index) => <span key={key}
                      className={changed.has(key) ? "evaluation-json-change" : undefined}>
                      {JSON.stringify({ [key]: value }, null, 2).slice(2, -2)}{index < entries.length - 1 ? ",\n" : "\n"}
                    </span>)}{"}"}</> : text}</pre></>;
                } else if (json) {
                  content = fields.length ? fields.map(key => {
                    const hasValue = Object.hasOwn(json, key);
                    const value = hasValue ? json[key] : undefined;
                    return <div key={key} className="evaluation-comparison-field" data-changed={changed.has(key) || undefined}>
                      <div className="flex items-center justify-between gap-2"><code>{key}</code>
                        {changed.has(key) && <span className="text-xs text-muted-foreground">有变化</span>}</div>
                      <pre>{hasValue ? (typeof value === "string" && value ? value : JSON.stringify(value, null, 2)) : "缺少字段"}</pre>
                    </div>;
                  }) : <pre>{"{}"}</pre>;
                } else {
                  content = <>
                    {output.error && <ErrorNotice message={output.error} onRetry={output.onRetry} />}
                    <p className="text-sm text-muted-foreground">{output.message ?? result?.error ?? "暂无回答。"}</p>
                    {output.raw && <><h4 className="text-sm font-medium">模型原文{output.truncated && "（已截断）"}</h4><pre>{output.raw}</pre></>}
                  </>;
                }
                return <section key={arm.key} aria-label={title} className="min-w-0">
                  <Card size="compact" className="h-full">
                    <CardHeader><CardTitle as="h3">{title}</CardTitle>
                      {result && <CardAction><AnimatedBadge size="sm" status={resultTones[result.status]}>{resultLabel(result)}</AnimatedBadge></CardAction>}
                      {model && <p className="break-all text-xs text-muted-foreground">{model}{arm.outputMode && ` · ${arm.outputMode === "native" ? "Mastra 结构化" : "提示词与结果校验"}`}</p>}
                    </CardHeader>
                    <CardContent className="grid content-start gap-3">{content}</CardContent>
                    {result?.runStatus && <CardFooter className="mt-auto"><Button size="sm" variant="outline" onClick={() => onOpenRun(result)}>查看运行 <ArrowUpRight size={13} aria-hidden="true" /></Button></CardFooter>}
                  </Card>
                </section>;
              })}
            </div>
          </>}
        </TabsContent>)}
      </Tabs>
    </div>
  </Drawer>;
}
