import { useId, useState } from "react";
import { Check, ChevronDown, Circle, CirclePause, CircleX, Clock3, Minus, X } from "lucide-react";
import { builtinNodeRegistry, type WorkflowDraft, type WorkflowNodeRunStatus, type WorkflowRunSnapshot } from "@orbit/workflow-core";

import { Button } from "../../components/beui/components/motion/button/base";
import { WorkbenchRunNodeDetails } from "./WorkbenchRunNodeDetails";

const phases = {
  pending: { label: "待执行", icon: Circle, tone: "text-muted-foreground" },
  ready: { label: "已就绪", icon: Circle, tone: "text-primary" },
  running: { label: "运行中", icon: Clock3, tone: "text-primary" },
  waiting: { label: "等待审批", icon: CirclePause, tone: "text-primary" },
  succeeded: { label: "已完成", icon: Check, tone: "text-primary" },
  failed: { label: "失败", icon: CircleX, tone: "text-destructive" },
  skipped: { label: "已跳过", icon: Minus, tone: "text-muted-foreground" },
  cancelled: { label: "已取消", icon: X, tone: "text-muted-foreground" },
} satisfies Record<WorkflowNodeRunStatus, { label: string; icon: typeof Check; tone: string }>;

const nodeKinds: Record<string, string> = { start: "输入", agent: "Agent", end: "输出" };
const seconds = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

/** 显示快照中的时间差，保留毫秒级节点的可读精度。 */
export function formatRunDuration(ms: number) {
  return ms < 1000 ? `${ms} 毫秒` : `${seconds.format(ms / 1000)} 秒`;
}

/** 按实际开始时间展示节点。尚未执行的节点保留定义顺序，且不显示时间。 */
export function WorkbenchRunTimeline({ run, definition }: { run: WorkflowRunSnapshot; definition?: WorkflowDraft | null }) {
  const id = useId();
  const [selection, setSelection] = useState<string>();
  const nodes = new Map(definition?.nodes.map((node, index) => [node.id, { node, index }]));
  const steps = Object.values(run.nodeRuns).sort((a, b) => {
    if (a.startedAt !== b.startedAt) {
      if (a.startedAt === undefined) return 1;
      if (b.startedAt === undefined) return -1;
      return a.startedAt - b.startedAt;
    }
    return (nodes.get(a.nodeId)?.index ?? 0) - (nodes.get(b.nodeId)?.index ?? 0);
  });
  const start = run.startedAt ?? steps[0]?.startedAt;
  return <section aria-label="执行时间线" className="min-w-0">
    <h3 className="mb-3 text-sm font-semibold">执行时间线 <span className="ml-1 text-xs font-normal text-muted-foreground">{steps.length} 个节点</span></h3>
    {steps.length ? <ol className="min-w-0">
      {steps.map((step, index) => {
        const node = nodes.get(step.nodeId)?.node;
        const kind = node?.type ?? step.nodeId;
        const typeLabel = builtinNodeRegistry.has(kind) ? builtinNodeRegistry.get(kind)?.label : undefined;
        const title = node?.label || typeLabel || step.nodeId;
        const kindLabel = nodeKinds[kind] ?? typeLabel ?? kind;
        const phase = phases[step.status];
        const PhaseIcon = phase.icon;
        const rejected = kind === "human-approval" ? step.output?.rejected : undefined;
        const phaseLabel = rejected && typeof rejected === "object" && "action" in rejected && rejected.action === "reject" ? "已拒绝" : phase.label;
        const elapsed = step.durationMs ?? (step.startedAt !== undefined && step.finishedAt !== undefined ? step.finishedAt - step.startedAt : undefined);
        const offset = start !== undefined && step.startedAt !== undefined ? Math.max(0, step.startedAt - start) : undefined;
        const expanded = selection === step.nodeId;
        const detailsId = `${id}-${index}`;
        return <li key={step.nodeId} className="relative grid min-w-0 grid-cols-[1.75rem_minmax(0,1fr)] gap-3 pb-4 last:pb-0">
          {index < steps.length - 1 ? <span aria-hidden="true" className="absolute bottom-0 left-[13.5px] top-6 w-px bg-border" /> : null}
          <span aria-hidden="true" className={`relative grid size-7 place-items-center rounded-lg border border-border bg-background ${phase.tone}`}><PhaseIcon size={15} /></span>
          <div className="min-w-0 pt-0.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
              {step.attempt > 0 ? <Button type="button" variant="ghost" size="sm"
                className="h-auto min-w-0 max-w-full justify-start gap-1 rounded-md px-0.5 py-0.5 text-left text-sm font-medium text-foreground"
                aria-label={`查看 ${title} 的节点详情`} aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined}
                onClick={() => setSelection(expanded ? undefined : step.nodeId)}>
                <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{title}</span>
                <ChevronDown size={13} aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
              </Button> : <p className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{title}</p>}
              {offset !== undefined ? <span className="text-xs tabular-nums text-muted-foreground" title="从运行开始计时">+{formatRunDuration(offset)}</span> : null}
            </div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
              {kindLabel !== title ? <span>{kindLabel}</span> : null}<span className={phase.tone}>{phaseLabel}</span>
              {elapsed !== undefined ? <span className="tabular-nums">耗时 {formatRunDuration(Math.max(0, elapsed))}</span> : null}
              {step.attempt > 1 ? <span>第 {step.attempt} 次尝试</span> : null}
            </div>
            {step.error ? <p className={`mt-1 text-xs [overflow-wrap:anywhere] ${step.handledError ? "text-muted-foreground" : "text-destructive"}`}>{step.handledError ? "已处理 · " : ""}{step.error.message}（{step.error.code}）</p> : null}
            {expanded ? <WorkbenchRunNodeDetails id={detailsId} run={run} step={step} definition={definition} /> : null}
          </div>
        </li>;
      })}
    </ol> : <p className="text-sm text-muted-foreground">还没有节点执行记录。</p>}
  </section>;
}
