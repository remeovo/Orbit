import { useEffect, useState } from "react";
import { ArrowLeft, Plus } from "lucide-react";
import type { EvaluationHistoryPage, EvaluationReport } from "@orbit/runtime-contracts";
import { evaluationsApi } from "../../api/evaluations";
import { Loader } from "../../components/beui/components/motion/loader";
import { Button } from "../../components/beui/components/motion/button/base";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { getErrorMessage } from "../../lib/errors/error-factory";
import { EvaluationForm, type EvaluationSeed } from "./EvaluationForm";
import { EvaluationHistory } from "./EvaluationHistory";
import { EvaluationReportView } from "./EvaluationReportView";
import "./evaluations.css";

/** 评测入口先显示历史记录，按记录打开或创建报告。 */
export function EvaluationsView({ seed }: { seed?: EvaluationSeed }) {
  const [history, setHistory] = useState<EvaluationHistoryPage>();
  const [cursors, setCursors] = useState<string[]>([]);
  const [id, setId] = useState<string>();
  const [report, setReport] = useState<EvaluationReport>();
  const [creating, setCreating] = useState(Boolean(seed));
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const cursor = cursors.at(-1);
  useEffect(() => {
    if (creating) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      let active: boolean;
      try {
        if (id) {
          const next = await evaluationsApi.get(id, controller.signal);
          if (controller.signal.aborted) return;
          setReport(next);
          active = next.completed < next.total;
        } else {
          const next = await evaluationsApi.history(controller.signal, cursor);
          if (controller.signal.aborted) return;
          setHistory(next);
          active = next.items.some(item => item.completed < item.total);
        }
        setError("");
        if (active) timer = setTimeout(() => void load(), 1_500);
      } catch (error) {
        if (!controller.signal.aborted) setError(getErrorMessage(error));
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [id, cursor, creating, reload]);

  async function cancel(current: EvaluationReport) {
    setCancelling(true);
    try {
      const next = await evaluationsApi.cancel(current.id);
      setReport(previous => previous?.id === next.id ? next : previous);
      setReload(value => value + 1);
    } catch (error) { setError(getErrorMessage(error)); }
    finally { setCancelling(false); }
  }

  function showHistory() {
    setError(""); setCreating(false); setId(undefined); setReport(undefined);
  }

  function openReport(nextId: string) {
    setError(""); setId(nextId); setReport(undefined);
  }

  const isHistory = !id && !creating;
  const source = creating && report?.id === id ? report : undefined;
  return <div className="evaluation-view">
    <header>
      {isHistory ? <h1>评测记录</h1> : !source && <Button type="button" size="sm" variant="ghost" onClick={showHistory}>
        <ArrowLeft size={16} aria-hidden="true" />返回评测记录
      </Button>}
      {isHistory && <Button size="sm" onClick={() => { setError(""); setCreating(true); }}><Plus size={16} aria-hidden="true" />新建评测</Button>}
      {!creating && id && report?.id === id && report.completed < report.total && <Button size="sm" variant="outline" disabled={cancelling} onClick={() => void cancel(report)}>停止评测</Button>}
    </header>
    {error && <ErrorNotice message={error} onRetry={() => setReload(value => value + 1)} />}
    {creating ? <EvaluationForm seed={seed} source={source} onClose={source ? () => setCreating(false) : showHistory} onCreate={async input => {
      const next = source ? await evaluationsApi.retest(source.id, { name: input.name, candidate: input.target.candidate, samplesPerCase: input.samplesPerCase })
        : await evaluationsApi.create(input);
      setCursors([]); setHistory(undefined); setId(next.id); setReport(next); setCreating(false);
    }} /> : <div className="evaluation-workspace">
      {id && report?.id === id ? <EvaluationReportView key={id} report={report} onRetest={() => { setError(""); setCreating(true); }} onOpenReport={openReport} /> : !id && history ? <EvaluationHistory page={history}
        onOpen={openReport}
        onPrevious={cursor ? () => { setHistory(undefined); setCursors(values => values.slice(0, -1)); } : undefined}
        onNext={next => { setHistory(undefined); setCursors(values => [...values, next]); }} />
        : !error && <div className="flex items-center gap-2"><Loader size={16} label="正在读取评测" />正在读取评测…</div>}
    </div>}
  </div>;
}
