import { useEffect, useRef, useState } from "react";
import type { BrowserWorkflowRunPage } from "@orbit/runtime-contracts";
import { fetchWorkflowRunPage } from "../../api/workflows";
import { Button } from "../../components/beui/components/motion/button/base";
import { ErrorNotice } from "../../components/feedback/ErrorNotice";
import { getErrorMessage } from "../../lib/errors/error-factory";
import { WorkbenchRunDetails } from "./WorkbenchRunDetails";
import { workbenchRunStatuses } from "./use-workbench-run";

const modes = { draft: "草稿试跑", "node-test": "节点试跑", production: "发布版本" };
const dateTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium" });

/** 从持久化索引找回当前 Workflow 的运行，并在原侧栏打开详情。 */
export function WorkbenchWorkflowHistory({ workflowId, onBack }: { workflowId: string; onBack: () => void }) {
  const [history, setHistory] = useState<BrowserWorkflowRunPage>();
  const [selected, setSelected] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ message: string; cursor?: string }>();
  const request = useRef<AbortController>();

  async function read(cursor?: string) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setFailure(undefined);
    try {
      const page = await fetchWorkflowRunPage(workflowId, { cursor, signal: controller.signal });
      if (controller.signal.aborted) return;
      setHistory(previous => {
        if (!cursor || !previous) return page;
        // 已读取的运行可能完结并移到下一页，保留同一个 ID 的最新摘要。
        const runs = new Map(previous.items.map(item => [item.id, item]));
        for (const item of page.items) runs.set(item.id, item);
        return { ...page, items: [...runs.values()], statusRefreshIncomplete: previous.statusRefreshIncomplete || page.statusRefreshIncomplete };
      });
    } catch (cause) {
      if (!controller.signal.aborted) setFailure({ message: getErrorMessage(cause), cursor });
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    void read();
    return () => {
      request.current?.abort();
      request.current = undefined;
    };
  }, [workflowId]);

  if (selected) return <>
    <WorkbenchRunDetails key={selected} runId={selected} active />
    <footer className="orbit-drawer-footer flex-wrap">
      <Button variant="ghost" size="sm" onClick={onBack}>返回草稿</Button>
      <Button variant="outline" size="sm" onClick={() => { setSelected(undefined); void read(); }}>返回运行历史</Button>
    </footer>
  </>;

  return <>
    <div className="orbit-drawer-body grid min-w-0 content-start gap-3" aria-busy={loading}>
      {failure ? <ErrorNotice message={failure.message} onRetry={() => void read(failure.cursor)} /> : null}
      {history?.statusRefreshIncomplete ? <p role="status" className="text-xs text-muted-foreground">部分运行状态暂未核实，打开详情可查询当前状态。</p> : null}
      {history?.items.length ? <ul aria-label="Workflow 运行记录" className="grid min-w-0 gap-2">
        {history.items.map(run => <li key={run.id} className="min-w-0">
          <Button type="button" variant="outline" size="sm" className="h-auto w-full min-w-0 flex-wrap justify-between gap-x-2 gap-y-1 rounded-lg px-3 py-2 text-left disabled:opacity-60"
            disabled={loading} onClick={() => setSelected(run.id)}>
            <span className="grid min-w-0 gap-0.5">
              <span className="font-medium">{modes[run.mode]}</span>
              <span className="text-muted-foreground"><time dateTime={new Date(run.createdAt).toISOString()}>{dateTime.format(run.createdAt)}</time> · <span className="font-mono" title={run.id}>{run.id.slice(0, 8)}</span></span>
            </span>
            <span>{workbenchRunStatuses[run.status]}</span>
          </Button>
        </li>)}
      </ul> : null}
      {loading ? <p role="status" className="text-sm text-muted-foreground">正在读取运行历史…</p> : null}
      {!loading && !failure && history?.items.length === 0 ? <p className="text-sm text-muted-foreground">这条 Workflow 还没有运行记录。</p> : null}
      {history?.nextCursor ? <Button variant="ghost" size="sm" className="justify-self-center" disabled={loading} onClick={() => void read(history.nextCursor)}>加载更早的运行</Button> : null}
    </div>
    <footer className="orbit-drawer-footer flex-wrap">
      <Button variant="ghost" size="sm" onClick={onBack}>返回草稿</Button>
      <Button variant="outline" size="sm" disabled={loading} onClick={() => void read()}>刷新运行历史</Button>
    </footer>
  </>;
}
