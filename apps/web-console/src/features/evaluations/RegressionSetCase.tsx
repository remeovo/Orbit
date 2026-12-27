import { useState } from "react";
import type { EvaluationCase, EvaluationCaseSource, RegressionSetEntry } from "@orbit/runtime-contracts";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkspaceDisclosure } from "../../components/controls/WorkspaceDisclosure";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { getErrorMessage } from "../../lib/errors/error-factory";

/** Review source evidence and edit the draft JSON without changing provenance. */
export function RegressionSetCase({ entry, editable, busy, onSave, onOpenSource }: {
  entry: RegressionSetEntry; editable: boolean; busy: boolean;
  onSave: (item: EvaluationCase) => Promise<void>; onOpenSource: (source: EvaluationCaseSource) => void;
}) {
  const [text, setText] = useState<string>();
  const [error, setError] = useState("");
  async function save() {
    if (text === undefined) return;
    let item: EvaluationCase;
    try { item = JSON.parse(text); }
    catch { setError("请检查用例 JSON 格式。"); return; }
    try { await onSave(item); setText(undefined); setError(""); }
    catch (error) { setError(getErrorMessage(error)); }
  }
  return <WorkspaceDisclosure label={entry.item.name}>
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">候选 v{entry.source.version} · 第 {entry.source.sampleIndex + 1} 次采样</span>
        <Button size="sm" variant="ghost" onClick={() => onOpenSource(entry.source)}>查看失败来源</Button>
      </div>
      {error && <ErrorNotice message={error} />}
      {text === undefined ? <>
        <pre className="evaluation-diff-source whitespace-pre-wrap break-words">{JSON.stringify(entry.item, null, 2)}</pre>
        {editable && <Button size="sm" variant="outline" className="justify-self-start" disabled={busy} onClick={() => setText(JSON.stringify(entry.item, null, 2))}>编辑用例</Button>}
      </> : <>
        <textarea aria-label="用例 JSON" rows={8} className="input agent-code-input" value={text} spellCheck={false} disabled={busy} onChange={event => setText(event.target.value)} />
        <div className="flex gap-2">
          <Button size="sm" onClick={() => void save()} disabled={busy}>保存用例</Button>
          <Button size="sm" variant="ghost" onClick={() => { setText(undefined); setError(""); }} disabled={busy}>取消编辑</Button>
        </div>
      </>}
    </div>
  </WorkspaceDisclosure>;
}
