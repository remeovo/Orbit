import { ChevronRight } from "lucide-react";
import type { EvaluationHistoryPage, EvaluationSummary } from "@orbit/runtime-contracts";
import { AnimatedBadge } from "../../components/beui/components/motion/animated-badge";
import { Button } from "../../components/beui/components/motion/button/base";
import { Card, CardContent } from "../../components/beui/components/motion/card";
import { Table, type TableColumn } from "../../components/beui/components/motion/table";

const kinds = { agent: "Agent", skill: "Skill", workflow: "Workflow" };
const dateTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });

/** 每行代表一次保存的评测，打开后读取该次运行的固定报告。 */
export function EvaluationHistory({ page, onOpen, onPrevious, onNext }: {
  page: EvaluationHistoryPage;
  onOpen: (id: string) => void;
  onPrevious?: () => void;
  onNext: (cursor: string) => void;
}) {
  const columns: TableColumn<EvaluationSummary>[] = [
    { key: "name", header: "评测名称", width: "48%", cell: item => <Button type="button" size="sm" variant="ghost"
      onClick={event => { event.stopPropagation(); onOpen(item.id); }} aria-label={item.name} title={item.name} className="w-full min-w-0 justify-between">
      <span className="grid min-w-0 text-left"><span className="truncate">{item.name}</span>
        <span className="truncate text-xs text-muted-foreground">{item.datasetName}</span></span><ChevronRight size={15} aria-hidden="true" className="shrink-0" />
    </Button> },
    { key: "mode", header: "对象与模式", width: "18%", cell: ({ target }) => <span className="text-xs">{kinds[target.kind]} · {target.mode === "single" ? "单版验收" : "版本对比"}</span> },
    { key: "progress", header: "进度", width: "15%", cell: ({ completed, total }) => <AnimatedBadge size="sm" showIcon={false}
      status={completed === total ? "neutral" : "loading"}>{completed} / {total} 已结束</AnimatedBadge> },
    { key: "created", header: "创建时间", width: "19%", cell: ({ createdAt }) => <time dateTime={new Date(createdAt).toISOString()}
      className="text-xs text-muted-foreground tabular-nums">{dateTime.format(createdAt)}</time> },
  ];
  return <section className="evaluation-record-list" aria-label="评测记录">
    {page.items.length ? <Table className="rounded-xl" data={page.items} columns={columns} getRowId={item => item.id}
      onRowClick={item => onOpen(item.id)} minColumnWidth={124} rowHeight={58} height={Math.min(581, (page.items.length + 1) * 58 + 1)} />
      : <Card size="compact"><CardContent>还没有评测。发布 Agent 版本后，即可导入数据集开始验收。</CardContent></Card>}
    {(onPrevious || page.nextCursor) && <nav className="flex justify-end gap-2" aria-label="评测记录分页">
      <Button size="sm" variant="outline" onClick={onPrevious} disabled={!onPrevious}>上一页</Button>
      <Button size="sm" variant="outline" onClick={() => { if (page.nextCursor) onNext(page.nextCursor); }} disabled={!page.nextCursor}>下一页</Button>
    </nav>}
  </section>;
}
