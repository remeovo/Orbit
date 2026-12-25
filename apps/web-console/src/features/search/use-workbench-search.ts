import { useEffect, useState } from "react";
import { normalizeWorkbenchSearchText, type WorkbenchSearchKind, type WorkbenchSearchResult } from "@orbit/runtime-contracts";
import { searchWorkbench } from "../../api/workbench-search";

/** 防抖查询与取消。输入变化后旧结果立即失效。 */
export function useWorkbenchSearch(query: string, kind: WorkbenchSearchKind | undefined, composing: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [outcome, setOutcome] = useState<{ key: string; result?: WorkbenchSearchResult }>();
  const searchable = !composing && Boolean(normalizeWorkbenchSearchText(query));
  const key = JSON.stringify([query, kind, attempt]);

  useEffect(() => {
    if (!searchable) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void searchWorkbench({ query: query.trim(), kind }, controller.signal).then(
        result => { if (!controller.signal.aborted) setOutcome({ key, result }); },
        () => { if (!controller.signal.aborted) setOutcome({ key }); },
      );
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [key, kind, query, searchable]);

  const settled = searchable && outcome?.key === key;
  return {
    result: settled ? outcome.result : undefined,
    loading: searchable && !settled,
    failed: settled && !outcome.result,
    retry: () => setAttempt(value => value + 1),
  };
}
