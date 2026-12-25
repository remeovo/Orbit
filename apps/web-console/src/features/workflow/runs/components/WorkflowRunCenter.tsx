import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import type { WorkflowRunCenterFilter, WorkflowRunCenterItem } from "@orbit/runtime-contracts";
import { Button } from "../../../../components/beui/components/motion/button/base";
import { ErrorNotice } from "../../../../components/feedback/ErrorNotice";
import { WorkspaceSelect } from "../../../../components/controls/WorkspaceSelect";
import { runDate, runDuration, runModeLabels, runStatusLabels } from "../run-center-labels";
import { useWorkflowRunCenter } from "../use-workflow-run-center";
import { WorkflowRunCenterDetail } from "./WorkflowRunCenterDetail";

/** 工作台内跨流程查看运行及进入详情的入口。 */
export function WorkflowRunCenter({ active, workflows }: { active: boolean; workflows: readonly { id: string; name: string }[] }) {
  const [filter, setFilter] = useState<WorkflowRunCenterFilter>({ mode: "production" });
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<WorkflowRunCenterItem>();
  const openedFrom = useRef<HTMLButtonElement>();
  const cursor = cursors[cursors.length - 1];
  const { result, loading, error } = useWorkflowRunCenter(active, filter, cursor, revision);
  const page = result?.data;
  const refresh = () => setRevision(value => value + 1);

  useEffect(() => { if (!active) setSelected(undefined); }, [active]);

  function updateFilter(next: WorkflowRunCenterFilter) {
    setFilter(next);
    setCursors([undefined]);
  }

  function closeDetail() {
    setSelected(undefined);
    const trigger = openedFrom.current;
    requestAnimationFrame(() => { if (trigger?.isConnected) trigger.focus(); });
  }

  return <div className="orbit-run-center">
    <header className="orbit-run-center-header"><h1>运行中心</h1>
      <Button type="button" variant="outline" size="sm" onClick={refresh} disabled={loading}><RefreshCw size={14} aria-hidden="true" />刷新</Button>
    </header>
    <div className="orbit-run-center-filters" role="group" aria-label="筛选运行">
      <WorkspaceSelect aria-label="按运行状态筛选" value={filter.status ?? ""} onValueChange={value => updateFilter({ ...filter, status: (value || undefined) as WorkflowRunCenterFilter["status"] })}>
        <option value="">全部状态</option>{Object.entries(runStatusLabels).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
      </WorkspaceSelect>
      <WorkspaceSelect aria-label="按运行类型筛选" value={filter.mode ?? ""} onValueChange={value => updateFilter({ ...filter, mode: (value || undefined) as WorkflowRunCenterFilter["mode"] })}>
        <option value="">全部运行类型</option>{Object.entries(runModeLabels).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
      </WorkspaceSelect>
      <WorkspaceSelect aria-label="按 Workflow 筛选" value={filter.workflowId ?? ""} onValueChange={value => updateFilter({ ...filter, workflowId: value || undefined })}>
        <option value="">全部 Workflow</option>{workflows.map(workflow => <option key={workflow.id} value={workflow.id}>{workflow.name}</option>)}
      </WorkspaceSelect>
    </div>
    {error && <ErrorNotice message={error} onRetry={refresh} />}
    {page?.statusRefreshIncomplete && <p role="status" className="orbit-run-center-notice">部分运行仍在核对，列表先显示已有记录。</p>}
    {loading && !page && <p role="status" className="orbit-run-center-notice">正在读取运行记录…</p>}
    {result && result.data.items.length > 0 ? <table className="orbit-run-center-table" aria-label="Workflow 运行记录">
      <thead><tr><th scope="col">Workflow</th><th scope="col">状态</th><th scope="col">开始时间</th><th scope="col">耗时</th></tr></thead>
      <tbody>{result.data.items.map(item => <tr key={item.id} data-active-run={item.status === "waiting" || item.status === "running" || item.status === "queued"}>
        <th scope="row"><button type="button" className="orbit-run-center-link" onClick={event => { openedFrom.current = event.currentTarget; setSelected(item); }}>
          <span><strong>{item.workflowName}</strong><small>{item.version === null ? runModeLabels[item.mode] : `v${item.version}`}{item.scheduleId ? " · 定时计划" : ""} · {item.id.slice(0, 8)}</small></span><ArrowUpRight size={14} aria-hidden="true" />
        </button></th>
        <td><span className="orbit-run-center-status" data-status={item.status}>{runStatusLabels[item.status]}</span></td>
        <td>{runDate.format(item.startedAt ?? item.createdAt)}</td>
        <td>{runDuration(item.startedAt, item.finishedAt, result.at)}</td>
      </tr>)}</tbody>
    </table> : page && <p role="status" className="orbit-run-center-notice">当前没有符合条件的运行。</p>}
    {(cursor || page?.nextCursor) && <nav className="orbit-run-center-pagination" aria-label="运行记录分页">
      <Button size="sm" variant="outline" disabled={!cursor || loading} onClick={() => setCursors(items => items.slice(0, -1))}>上一页</Button>
      <span>第 {cursors.length} 页</span>
      <Button size="sm" variant="outline" disabled={!page?.nextCursor || loading} onClick={() => setCursors(items => [...items, page?.nextCursor])}>下一页</Button>
    </nav>}
    {active && selected && <WorkflowRunCenterDetail key={selected.id} item={selected} onClose={closeDetail} onChanged={next => {
      refresh();
      if (next.id !== selected.id) setSelected(current => current?.id === selected.id ? {
        ...current, id: next.id, scheduleId: undefined, status: next.status, createdAt: next.createdAt, startedAt: next.startedAt, finishedAt: next.finishedAt,
      } : current);
    }} />}
  </div>;
}
