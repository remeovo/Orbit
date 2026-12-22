import { useCallback, useEffect, useState } from "react";
import type { BrowserIdentitySession, BrowserWorkflowApprovalPage, BrowserWorkflowRun } from "@orbit/runtime-contracts";
import { requestJson } from "../../api/client";
import { Button } from "../../components/beui/components/motion/button/base";
import { useTenantTask } from "../tenant-skills/use-tenant-task";
import { TenantRunPanel } from "../tenant-workflows/TenantRunPanel";

const dateTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });

/** 汇总当前组织的审批待办，审批表单继续由运行详情管理。 */
export function TenantApprovalsPage({ session, onSessionInvalid }: { session: BrowserIdentitySession; onSessionInvalid: () => void }) {
  const { run, busy, error } = useTenantTask(onSessionInvalid);
  const [page, setPage] = useState<BrowserWorkflowApprovalPage>();
  const [selected, setSelected] = useState("");
  const load = (cursor?: string) => void run(async signal => {
    const query = cursor ? `?${new URLSearchParams({ cursor })}` : "";
    const { data } = await requestJson<{ data: BrowserWorkflowApprovalPage }>(`/api/workflow-approvals${query}`, { signal }, session);
    if (signal.aborted) return;
    setPage(previous => cursor && previous ? {
      ...data,
      items: [...new Map([...previous.items, ...data.items].map(item => [item.id, item])).values()],
      statusRefreshIncomplete: previous.statusRefreshIncomplete || data.statusRefreshIncomplete,
    } : data);
  }, true);
  useEffect(() => { load(); }, []);

  const onRunChange = useCallback((run: BrowserWorkflowRun) => {
    const waiting = run.waiting?.waiting;
    setPage(previous => {
      if (!previous?.items.some(item => item.id === run.id)) return previous;
      if (run.status !== "waiting" || waiting?.kind !== "approval" || run.spaceWorkflow?.invalidated || waiting.deadline <= Date.now()) {
        return { ...previous, items: previous.items.filter(item => item.id !== run.id) };
      }
      return { ...previous, items: previous.items.map(item => item.id === run.id ? { ...item, deadline: waiting.deadline } : item) };
    });
  }, []);

  return <main className="tenant-layout">
    <section className="tenant-card" aria-label="审批待办">
      <div className="tenant-actions"><h1>待我审批</h1><Button variant="ghost" size="sm" disabled={busy} onClick={() => load()}>刷新待办</Button></div>
      {busy ? <p role="status">正在检查待办…</p> : null}
      {error ? <p role="alert" className="tenant-error">{error}</p> : null}
      {page?.statusRefreshIncomplete ? <p role="status">部分运行状态暂未核实，请刷新待办。</p> : null}
      {page?.items.length === 0 && !busy && !error ? <p>{page.nextCursor ? "已检查的运行中暂无待办，可继续查看。"
        : page.statusRefreshIncomplete ? "暂无已确认的待审批运行。" : "暂无待审批运行。"}</p> : null}
      {page?.items.length ? <ul className="grid gap-2">{page.items.map(item => <li key={item.id} className="grid min-w-0 gap-1">
        <Button variant="ghost" size="sm" className="w-fit max-w-full" aria-describedby={`approval-${item.id}`} aria-pressed={item.id === selected}
          onClick={() => setSelected(item.id)}><span className="truncate">{item.workflowName}</span></Button>
        <p id={`approval-${item.id}`} className="tenant-caption break-words">{item.id.slice(0, 8)} · 截止 {dateTime.format(item.deadline)}</p>
      </li>)}</ul> : null}
      {page?.nextCursor ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => load(page.nextCursor)}>查看更多运行</Button> : null}
    </section>
    {selected ? <TenantRunPanel key={selected} runId={selected} session={session} onSessionInvalid={onSessionInvalid} onRunChange={onRunChange} /> : null}
  </main>;
}
