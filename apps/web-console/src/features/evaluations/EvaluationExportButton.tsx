import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { evaluationsApi } from "../../api/evaluations";
import { Button } from "../../components/beui/components/motion/button/base";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { getErrorMessage } from "../../lib/errors/error-factory";

/** 下载当前保存记录的版本、输出和评分证据。 */
export function EvaluationExportButton({ id }: { id: string }) {
  const request = useRef<AbortController>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), [id]);

  async function download() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const evidence = await evaluationsApi.evidence(id, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(evidence, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `orbit-evaluation-${id}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      if (!controller.signal.aborted) setError(getErrorMessage(error));
    } finally {
      request.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <div className="grid gap-2">
    <Button type="button" size="sm" variant="outline" className="justify-self-start" disabled={busy} onClick={() => void download()}>
      <Download size={15} aria-hidden="true" />{busy ? "正在导出…" : "导出证据"}
    </Button>
    {error && <ErrorNotice message={error} onRetry={() => void download()} />}
  </div>;
}
