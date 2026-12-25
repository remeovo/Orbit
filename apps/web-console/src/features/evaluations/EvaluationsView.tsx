import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import type { EvaluationReport, EvaluationSummary } from "@orbit/runtime-contracts";
import { evaluationsApi } from "../../api/evaluations";
import { Card, CardContent, CardTitle } from "../../components/beui/components/motion/card";
import { Loader } from "../../components/beui/components/motion/loader";
import { Button } from "../../components/beui/components/motion/button/base";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { getErrorMessage } from "../../lib/errors/error-factory";
import { EvaluationForm, type EvaluationSeed } from "./EvaluationForm";
import { EvaluationReportView } from "./EvaluationReportView";
import "./evaluations.css";

/** Workbench entry for Agent, Skill and Workflow version evaluations. */
export function EvaluationsView({ seed }: { seed?: EvaluationSeed }) {
  const [items, setItems] = useState<EvaluationSummary[]>();
  const [id, setId] = useState<string>();
  const [report, setReport] = useState<EvaluationReport>();
  const [creating, setCreating] = useState(Boolean(seed));
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const [list, detail] = await Promise.all([evaluationsApi.list(controller.signal), id ? evaluationsApi.get(id, controller.signal) : undefined]);
        if (controller.signal.aborted) return;
        setItems(list); setReport(detail); setError("");
        if (!id && list.length) setId(list[0].id);
        if (list.some(item => item.completed < item.total)) timer = setTimeout(() => void load(), 1_500);
      } catch (error) { if (!controller.signal.aborted) setError(getErrorMessage(error)); }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [id, reload]);

  async function cancel(report: EvaluationReport) {
    setCancelling(true);
    try { await evaluationsApi.cancel(report.id); setReload(value => value + 1); }
    catch (error) { setError(getErrorMessage(error)); }
    finally { setCancelling(false); }
  }

  return <div className="evaluation-view">
    <header><div><h1>版本评测</h1><p>验收一个 Agent 版本，或对比 Agent、Skill 和 Workflow 的发布版本。</p></div>
      {!creating && (report && report.completed < report.total
        ? <Button size="sm" variant="outline" disabled={cancelling} onClick={() => void cancel(report)}>停止评测</Button>
        : <Button size="sm" onClick={() => setCreating(true)}><Plus size={16} />新建评测</Button>)}</header>
    {error && <ErrorNotice message={error} onRetry={() => setReload(value => value + 1)} />}
    {creating ? <EvaluationForm seed={seed} onClose={() => setCreating(false)} onCreate={async input => {
      const next = await evaluationsApi.create(input);
      setId(next.id); setReport(next); setCreating(false);
    }} /> : <div className="evaluation-workspace">
      {Boolean(items?.length) && <Card size="compact" className="self-start">
        <CardContent><CardTitle as="h2" className="mb-2">评测记录</CardTitle>
          <nav className="evaluation-history" aria-label="评测记录">{items?.map(item => <Button type="button" key={item.id}
            variant={id === item.id ? "outline" : "ghost"} size="sm" className="h-auto w-full justify-start px-2 py-2"
            aria-current={id === item.id ? "true" : undefined} onClick={() => { setId(item.id); if (id !== item.id) setReport(undefined); }}>
            <span className="grid min-w-0 text-left"><strong className="truncate font-medium">{item.name}</strong>
              <span className="truncate text-xs text-muted-foreground">{item.datasetName} · {item.completed}/{item.total}</span></span>
          </Button>)}</nav>
        </CardContent>
      </Card>}
      {report ? <EvaluationReportView key={report.id} report={report} />
        : !items || id ? <div className="flex items-center gap-2"><Loader size={16} label="正在读取评测" />正在读取评测…</div>
        : <Card size="compact"><CardContent>还没有评测。发布 Agent 版本后，即可导入数据集开始验收。</CardContent></Card>}
    </div>}
  </div>;
}
