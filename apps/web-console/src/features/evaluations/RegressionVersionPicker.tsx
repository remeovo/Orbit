import { useEffect, useState } from "react";
import type { RegressionSetVersion, RegressionSetVersionSummary } from "@orbit/runtime-contracts";
import { regressionSetsApi } from "../../api/evaluation-regression-sets";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { getErrorMessage } from "../../lib/errors/error-factory";

/** Select a published version and load its immutable dataset for run preview. */
export function RegressionVersionPicker({ selected, onSelect, disabled }: {
  selected?: RegressionSetVersion; onSelect: (version?: RegressionSetVersion) => void; disabled: boolean;
}) {
  const [versions, setVersions] = useState<RegressionSetVersionSummary[]>();
  const [id, setId] = useState(selected?.id ?? "");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void regressionSetsApi.versions(controller.signal).then(items => {
      if (!controller.signal.aborted) setVersions(items);
    }, error => { if (!controller.signal.aborted) setError(getErrorMessage(error)); });
    return () => controller.abort();
  }, [retry]);
  const selectedId = selected?.id;
  useEffect(() => {
    if (!id || id === selectedId) return;
    const controller = new AbortController();
    void regressionSetsApi.version(id, controller.signal).then(version => {
      if (!controller.signal.aborted) onSelect(version);
    }, error => { if (!controller.signal.aborted) setError(getErrorMessage(error)); });
    return () => controller.abort();
  }, [id, onSelect, retry, selectedId]);

  return <div className="grid gap-2">
    <label htmlFor="evaluation-regression-version">回归集版本</label>
    <WorkspaceSelect id="evaluation-regression-version" value={id} disabled={disabled || !versions?.length}
      onValueChange={value => { setError(""); setId(value); onSelect(undefined); }}>
      {versions?.map(version => <option key={version.id} value={version.id}>{version.name} · v{version.version}</option>)}
    </WorkspaceSelect>
    {!versions && !error && <p role="status" className="text-sm">正在读取发布版本…</p>}
    {versions?.length === 0 && <p className="evaluation-hint">请先在「回归集」发布一个版本。</p>}
    {error && <ErrorNotice message={error} onRetry={() => { setError(""); setRetry(value => value + 1); }} />}
  </div>;
}
