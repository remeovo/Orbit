import { useEffect, useState } from "react";
import type { EvaluationCaseSource, RegressionSetDraft, RegressionSetSummary, RegressionSetVersion, RegressionSetVersionRef } from "@orbit/runtime-contracts";
import { regressionSetsApi } from "../../api/evaluation-regression-sets";
import { Button } from "../../components/beui/components/motion/button/base";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/beui/components/motion/card";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { getErrorMessage } from "../../lib/errors/error-factory";
import { RegressionSetCase } from "./RegressionSetCase";

/** Review drafts and immutable releases, and start an evaluation with a chosen release. */
export function RegressionSetsView({ initialSetId, initialVersion, onOpenSource, onEvaluate }: {
  initialSetId?: string; initialVersion?: RegressionSetVersionRef;
  onOpenSource: (source: EvaluationCaseSource) => void; onEvaluate: (version: RegressionSetVersion) => void;
}) {
  const [sets, setSets] = useState<RegressionSetSummary[]>();
  const [id, setId] = useState(initialSetId ?? "");
  const [draft, setDraft] = useState<RegressionSetDraft>();
  const [versionId, setVersionId] = useState(initialVersion?.id ?? "");
  const [version, setVersion] = useState<RegressionSetVersion>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void regressionSetsApi.list(controller.signal).then(items => {
      if (controller.signal.aborted) return;
      setSets(items); setId(current => current || items[0]?.id || "");
    }, error => { if (!controller.signal.aborted) setError(getErrorMessage(error)); });
    return () => controller.abort();
  }, [retry]);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    void regressionSetsApi.draft(id, controller.signal).then(value => {
      if (!controller.signal.aborted) setDraft(value);
    }, error => { if (!controller.signal.aborted) setError(getErrorMessage(error)); });
    return () => controller.abort();
  }, [id, retry]);
  useEffect(() => {
    if (!versionId) return;
    const controller = new AbortController();
    void regressionSetsApi.version(versionId, controller.signal).then(value => {
      if (!controller.signal.aborted) setVersion(value);
    }, error => { if (!controller.signal.aborted) setError(getErrorMessage(error)); });
    return () => controller.abort();
  }, [versionId, retry]);

  async function publish(current: RegressionSetDraft) {
    setBusy(true); setError("");
    try {
      const published = await regressionSetsApi.publish(current.id, current.revision);
      setDraft({ ...current, versions: [published, ...current.versions.filter(item => item.id !== published.id)] });
      setVersionId(published.id);
      setVersion(published);
    } catch (error) { setError(getErrorMessage(error)); }
    finally { setBusy(false); }
  }
  const current = draft?.id === id ? draft : undefined;
  const selected = version?.id === versionId && version?.setId === id ? version : undefined;
  const entries = versionId ? selected?.entries : current?.entries;
  return <section aria-label="回归集管理" className="evaluation-workspace grid gap-4">
    {error && <ErrorNotice message={error} onRetry={() => { setError(""); setRetry(value => value + 1); }} actionLabel="重新加载" />}
    {sets?.length === 0 && <p>还没有回归集。可在评测报告中将候选版本的失败用例加入回归集。</p>}
    {sets && sets.length > 0 && <Card size="compact"><CardContent className="grid gap-2">
      <label htmlFor="regression-set" className="text-sm font-medium">回归集</label>
      <WorkspaceSelect id="regression-set" disabled={busy} value={id} onValueChange={next => { setId(next); setVersionId(""); setError(""); }}>
        {sets.map(set => <option key={set.id} value={set.id}>{set.name}</option>)}
      </WorkspaceSelect>
      {current && <>
        <label htmlFor="regression-revision" className="text-sm font-medium">草稿与发布版本</label>
        <WorkspaceSelect id="regression-revision" value={versionId || "draft"} disabled={busy}
          onValueChange={next => { setVersionId(next === "draft" ? "" : next); setError(""); }}>
          <option value="draft">草稿 · {current.caseCount} 条用例</option>
          {current.versions.map(item => <option key={item.id} value={item.id}>v{item.version} · {item.caseCount} 条用例</option>)}
        </WorkspaceSelect>
      </>}
    </CardContent></Card>}
    {(!sets || (id && !entries)) && !error && <p role="status">正在读取回归集…</p>}
    {current && entries && <Card size="compact">
      <CardHeader><CardTitle as="h2">{current.name}{selected ? ` · v${selected.version}` : " · 草稿"}</CardTitle></CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex gap-2">
          {selected ? <Button size="sm" onClick={() => onEvaluate(selected)}>使用此版本评测</Button>
            : <Button size="sm" disabled={busy || !entries.length || current.versions[0]?.revision === current.revision}
              onClick={() => void publish(current)}>发布用例集版本</Button>}
        </div>
        {entries.map(entry => <RegressionSetCase key={`${versionId}:${entry.id}`} entry={entry} editable={!selected} busy={busy} onOpenSource={onOpenSource}
          onSave={async item => {
            setBusy(true);
            try { setDraft(await regressionSetsApi.edit(current.id, entry.id, current.revision, item)); }
            finally { setBusy(false); }
          }} />)}
      </CardContent>
    </Card>}
  </section>;
}
