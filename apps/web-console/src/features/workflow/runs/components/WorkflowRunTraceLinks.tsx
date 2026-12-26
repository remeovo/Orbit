import type { WorkflowRunTrace } from "@orbit/workflow-core";
import { WorkspaceDisclosure } from "../../../../components/controls/WorkspaceDisclosure";

const labels: Record<WorkflowRunTrace["kind"], string> = {
  start: "初次执行", recovery: "恢复执行", approval: "审批后执行",
};

function localTraceUrl(trace: WorkflowRunTrace): string | undefined {
  if (!trace.url || !/^[a-f0-9]{32}$/.test(trace.traceId)) return;
  try {
    const url = new URL(trace.url);
    if (["http:", "https:"].includes(url.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      && !url.username && !url.password && !url.search && !url.hash
      && /^\/project\/[a-zA-Z0-9_-]{1,128}\/traces\/[a-f0-9]{32}$/.test(url.pathname)
      && url.pathname.endsWith(`/${trace.traceId}`)) return url.href;
  } catch { /* 旧记录仍可用 Trace ID 查询。 */ }
}

/** 运行详情复用已持久化的诊断引用。 */
export function WorkflowRunTraceLinks({ traces }: { traces?: WorkflowRunTrace[] }) {
  if (!traces?.length) return null;
  return <WorkspaceDisclosure label="执行 Trace">
    <ul className="grid gap-2 py-1 text-sm" aria-label="Langfuse Trace">
      {traces.map(trace => {
        const url = localTraceUrl(trace);
        return <li key={trace.traceId} className="grid min-w-0 gap-0.5">
          <div className="flex flex-wrap items-baseline gap-x-2">
            {url ? <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-2">{labels[trace.kind]}</a> : <span>{labels[trace.kind]}</span>}
            <time className="text-xs text-muted-foreground">{new Date(trace.startedAt).toLocaleString()}</time>
          </div>
          <code className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{trace.traceId}</code>
        </li>;
      })}
    </ul>
    <p className="text-xs text-muted-foreground">Langfuse 批量上报观测，最近的记录可能稍后显示。</p>
  </WorkspaceDisclosure>;
}
