import { useEffect, useState } from "react";
import { FolderPlus } from "lucide-react";
import type { RegressionSetDraft, RegressionSetSummary } from "@orbit/runtime-contracts";
import { regressionSetsApi } from "../../api/evaluation-regression-sets";
import { Button } from "../../components/beui/components/motion/button/base";
import { Card, CardContent } from "../../components/beui/components/motion/card";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { WorkspaceInput } from "../../components/controls/WorkspaceInput";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { getErrorMessage } from "../../lib/errors/error-factory";

/** Save the currently selected failed candidate sample to a regression draft. */
export function EvaluationCaptureCase({ evaluationId, runId, onOpenSet }: {
  evaluationId: string; runId: string; onOpenSet: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [sets, setSets] = useState<RegressionSetSummary[]>();
  const [choice, setChoice] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<RegressionSetDraft>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void regressionSetsApi.list(controller.signal).then(items => {
      if (controller.signal.aborted) return;
      setSets(items);
      setChoice(current => items.some(item => item.id === current) ? current : items[0]?.id ?? "");
    }, error => { if (!controller.signal.aborted) setError(getErrorMessage(error)); });
    return () => controller.abort();
  }, [open, retry]);

  async function save() {
    setBusy(true); setError("");
    try {
      const source = { evaluationId, runId };
      setSaved(choice ? await regressionSetsApi.add(choice, source) : await regressionSetsApi.create(name, source));
    } catch (error) { setError(getErrorMessage(error)); }
    finally { setBusy(false); }
  }

  if (saved) return <div className="flex flex-wrap items-center gap-2">
    <span role="status" className="text-sm text-muted-foreground">已加入 {saved.name} 的草稿</span>
    <Button size="sm" variant="ghost" onClick={() => onOpenSet(saved.id)}>查看回归集</Button>
  </div>;
  if (!open) return <Button size="sm" variant="outline" className="justify-self-start" onClick={() => setOpen(true)}>
    <FolderPlus size={15} aria-hidden="true" />加入回归集
  </Button>;
  return <Card size="compact" variant="muted"><CardContent className="grid gap-2">
    {!sets && !error && <p role="status" className="text-sm">正在读取回归集…</p>}
    {error && <ErrorNotice message={error} onRetry={!sets ? () => { setError(""); setRetry(value => value + 1); } : undefined} />}
    {sets && <>
      <label htmlFor="regression-capture-set" className="text-sm">目标回归集</label>
      <WorkspaceSelect id="regression-capture-set" value={choice || "new"} disabled={busy} onValueChange={id => setChoice(id === "new" ? "" : id)}>
        <option value="new">新建回归集</option>
        {sets.map(set => <option key={set.id} value={set.id}>{set.name}</option>)}
      </WorkspaceSelect>
      {!choice && <WorkspaceInput aria-label="回归集名称" placeholder="回归集名称" value={name} maxLength={80}
        disabled={busy} onChange={event => setName(event.target.value)} />}
    </>}
    <div className="flex justify-end gap-2">
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setError(""); setOpen(false); }}>取消收录</Button>
      <Button size="sm" disabled={busy || !sets || (!choice && !name.trim())} onClick={() => void save()}>保存到草稿</Button>
    </div>
  </CardContent></Card>;
}
