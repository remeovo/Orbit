import { useEffect, useRef, useState } from "react";
import type { WorkflowDraft } from "@orbit/workflow-core";
import type { WorkflowVersionSummary } from "../../../../api/types";
import { Button } from "../../../../components/beui/components/motion/button/base";
import { WorkspaceSelect } from "../../../../components/controls/WorkspaceSelect";
import { getErrorMessage, UserInputError } from "../../../../lib/errors/error-factory";
import { runWorkflowRegression, type RegressionSide } from "./run-workflow-regression";
import { compareRegressionRuns, evaluateRegressionRun, parseRegressionCases, WORKFLOW_REGRESSION_LIMIT, WORKFLOW_REGRESSION_TEXT_LIMIT, type RegressionCase, type RegressionRun } from "./workflow-regression";

const example = JSON.stringify([{ name: "正常汇总", inputs: { amount: 30 }, expected: { total: 30 } }], null, 2);
const labels = { queued: "排队中", running: "运行中", waiting: "等待审批", succeeded: "已完成", failed: "执行失败", cancelled: "已取消", rejected: "启动被拒绝" };
const verdicts = { passed: "通过", failed: "未达预期", incomplete: "未判定" };
type RegressionRow = { test: RegressionCase } & Partial<Record<RegressionSide, RegressionRun>>;

function Result({ label, test, run, onOpenRun }: { label: string; test: RegressionCase; run?: RegressionRun; onOpenRun?: (id: string) => void }) {
  if (!run) return <p>{label} · 未执行</p>;
  const verdict = evaluateRegressionRun(test, run);
  const id = run.id;
  return <details>
    <summary>{label} · {verdict === "incomplete" ? labels[run.status] : verdicts[verdict]}{verdict !== "incomplete" && run.status === "waiting" ? " · 等待审批" : null}</summary>
    {id ? <p className="break-all text-xs">运行 ID {id}</p> : <p className="text-xs">{labels[run.status]}</p>}
    {run.waiting ? <p className="break-words text-xs">等待节点 {run.waiting.nodeId}</p> : null}
    {run.error ? <p className="break-words text-xs">{run.error.code} · {run.error.message}</p> : null}
    {run.output ? <pre className="overflow-x-auto text-xs">{JSON.stringify(run.output, null, 2)}</pre> : null}
    {id && onOpenRun ? <Button size="sm" variant="ghost" type="button" onClick={() => onOpenRun(id)}>打开运行详情</Button> : null}
  </details>;
}

/** 在发布面板编辑本机用例，并把已保存草稿与选定的发布版本交给 Runtime 执行。 */
export function WorkflowRegressionPanel({ draft, versions, canRun, onOpenRun }: {
  draft: WorkflowDraft; versions: WorkflowVersionSummary[]; canRun: boolean; onOpenRun: (id: string) => void;
}) {
  const key = `orbit:workflow-regression:v1:${draft.id}`;
  const [text, setText] = useState("");
  const [versionId, setVersionId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [batch, setBatch] = useState<{ baseline: number; revision: number; rows: RegressionRow[] }>();
  const active = useRef<AbortController>();
  const baseline = versions.find(version => version.id === versionId) ?? versions[0];

  useEffect(() => {
    try { setText(window.localStorage.getItem(key) ?? ""); }
    catch (error) { setError(getErrorMessage(error)); }
    return () => { const previous = active.current; active.current = undefined; previous?.abort(); };
  }, [key]);

  const save = () => {
    setError(""); setNotice("");
    try {
      const cases = parseRegressionCases(text);
      window.localStorage.setItem(key, text);
      setNotice(`已保存 ${cases.length} 条用例。`);
    } catch (error) { setError(getErrorMessage(error, { source: "input" })); }
  };

  const run = async () => {
    if (!canRun || !baseline || active.current) return;
    setError(""); setNotice("");
    let cases: RegressionCase[];
    try {
      cases = parseRegressionCases(text);
      if (!cases.length) throw new UserInputError("请至少填写一条回归用例。");
    } catch (error) { setError(getErrorMessage(error, { source: "input" })); return; }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setBatch({ baseline: baseline.version, revision: draft.revision, rows: cases.map(test => ({ test })) });
    try {
      await runWorkflowRegression({ cases, draft, versionId: baseline.id, signal: controller.signal, onRun: (name, side, run) => {
        if (active.current !== controller) return;
        setBatch(previous => previous && { ...previous, rows: previous.rows.map(row => row.test.name === name ? { ...row, [side]: run } : row) });
      } });
      if (active.current === controller) setNotice(controller.signal.aborted ? "回归已停止。" : "回归已结束。");
    } catch (error) { if (active.current === controller) setError(getErrorMessage(error)); }
    finally { if (active.current === controller) { active.current = undefined; setBusy(false); } }
  };

  return <details className="workflow-release-card">
    <summary className="cursor-pointer font-medium">发布前回归</summary>
    <section className="mt-3 grid min-w-0 gap-3" aria-label="发布前回归">
      <p>用例保存在当前浏览器，每组最多 {WORKFLOW_REGRESSION_LIMIT} 条。执行会调用流程配置的模型和工具。</p>
      <label><span>回归用例 JSON</span><textarea rows={7} maxLength={WORKFLOW_REGRESSION_TEXT_LIMIT} value={text} placeholder={example} disabled={busy}
        onChange={event => { setText(event.target.value); setNotice(""); }} /></label>
      <p>每条用例填写 name、inputs，以及 expected（完整输出）、expectedError（错误码）或 expectedApproval（审批节点 nodeId，可选 displayFields）。</p>
      {baseline ? <label><span>基准版本</span><WorkspaceSelect aria-label="基准版本" disabled={busy} value={baseline.id} onValueChange={setVersionId}>
        {versions.map(version => <option key={version.id} value={version.id}>v{version.version}</option>)}
      </WorkspaceSelect></label> : <p>发布首个版本后可作为基准。</p>}
      {!canRun && baseline ? <p>草稿同步完成后可运行回归。</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="ghost" type="button" disabled={busy || !text.trim()} onClick={save}>保存用例</Button>
        {busy ? <Button size="sm" variant="ghost" type="button" onClick={() => active.current?.abort()}>停止回归</Button>
          : <Button size="sm" variant="primary" type="button" disabled={!canRun || !baseline || !text.trim()} onClick={() => void run()}>运行回归</Button>}
      </div>
      {busy ? <p role="status">正在运行回归…</p> : null}
      {notice && !busy ? <p role="status">{notice}</p> : null}
      {error ? <div className="workflow-lifecycle-message error" role="alert">{error}</div> : null}
      {batch ? <div className="grid gap-2" aria-label="回归结果">
        <p>基准 v{batch.baseline} · 草稿 rev {batch.revision}</p>
        {batch.rows.map(({ test, baseline, draft }) => {
          const diff = compareRegressionRuns(baseline, draft, test);
          return <article key={test.name} className="min-w-0 rounded-md border border-border p-2" aria-label={test.name}>
            <strong className="break-words">{test.name}</strong> · {{ same: "结果一致", changed: "结果有变化", incomplete: "对比未完成" }[diff]}
            <Result label="发布版本" test={test} run={baseline} onOpenRun={busy ? undefined : onOpenRun} />
            <Result label="当前草稿" test={test} run={draft} onOpenRun={busy ? undefined : onOpenRun} />
          </article>;
        })}
      </div> : null}
    </section>
  </details>;
}
