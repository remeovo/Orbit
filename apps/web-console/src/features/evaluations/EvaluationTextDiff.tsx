import { useMemo, useState } from "react";
import { AnimatedBadge } from "../../components/beui/components/motion/animated-badge";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkspaceDisclosure } from "../../components/controls/WorkspaceDisclosure";
import { compareEvaluationLines } from "./evaluation-diff";

const pageSize = 150;

/** 带原始行号的左右对照。默认隐藏未改动行，可展开全文。 */
export function EvaluationTextDiff({ label, before, after, beforeTitle, afterTitle }: {
  label: string; before: string; after: string; beforeTitle: string; afterTitle: string;
}) {
  const diff = useMemo(() => compareEvaluationLines(before, after), [before, after]);
  const [full, setFull] = useState(false);
  const [limit, setLimit] = useState(pageSize);
  const rows = diff ? (full ? diff.rows : diff.rows.filter(row => row.changed)) : [];
  return <section className="evaluation-diff" aria-label={label}>
    <div className="evaluation-diff-toolbar">
      <h4 className="text-sm font-medium">{label}</h4>
      {diff && <>
        {diff.removed + diff.added ? <div className="flex flex-wrap gap-2">
          <AnimatedBadge size="sm" status="danger" showIcon={false}>−{diff.removed} 删除</AnimatedBadge>
          <AnimatedBadge size="sm" status="success" showIcon={false}>+{diff.added} 新增</AnimatedBadge>
        </div> : <p className="text-sm text-muted-foreground">内容一致</p>}
        <Button size="sm" variant="outline" aria-pressed={full} onClick={() => { setFull(value => !value); setLimit(pageSize); }}>
          {full ? "仅显示差异" : "显示完整内容"}
        </Button>
      </>}
    </div>
    {!diff && <>
      <p className="text-sm text-muted-foreground">内容差异较大，已达到逐行对比上限。</p>
      <WorkspaceDisclosure label={beforeTitle}><pre className="evaluation-diff-source">{before}</pre></WorkspaceDisclosure>
      <WorkspaceDisclosure label={afterTitle}><pre className="evaluation-diff-source">{after}</pre></WorkspaceDisclosure>
    </>}
    {rows.length > 0 && <div className="evaluation-diff-scroll">
      <table aria-label={label}>
        <thead><tr><th scope="col">{beforeTitle}</th><th scope="col">{afterTitle}</th></tr></thead>
        <tbody>{rows.slice(0, limit).map(row => <tr key={`${row.before?.number ?? ""}:${row.after?.number ?? ""}`}>
          {([row.before, row.after] as const).map((line, side) => <td key={side} data-change={line && row.changed ? (side ? "added" : "removed") : undefined}>
            {line && <div className="evaluation-diff-line">
              <span className="evaluation-diff-gutter" aria-hidden="true">{line.number} {row.changed ? (side ? "+" : "−") : " "}</span>
              {row.changed && <span className="sr-only">{side ? "新增" : "删除"} </span>}
              <code>{line.text}</code>
            </div>}
          </td>)}
        </tr>)}</tbody>
      </table>
    </div>}
    {rows.length > limit && <Button size="sm" variant="outline" onClick={() => setLimit(value => value + pageSize)}>
      显示更多行（{limit} / {rows.length}）
    </Button>}
  </section>;
}
