import { useState } from "react";
import { ArrowUpRight, Braces, CalendarClock, Ellipsis, History, Pause, Play, Trash2 } from "lucide-react";
import type { WorkflowScheduleView } from "@orbit/runtime-contracts";
import { AnimatedBadge } from "../../../components/beui/components/motion/animated-badge";
import { Button } from "../../../components/beui/components/motion/button/base";
import { Card } from "../../../components/beui/components/motion/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/beui/components/motion/dropdown-menu";
import { WorkspaceDisclosure } from "../../../components/controls/WorkspaceDisclosure";
import { weekdays } from "./WorkflowScheduleForm";

const labels = { pending: "正在确认", started: "已提交运行", missed: "错过计划时间", overlap: "上次运行尚未结束", failed: "启动失败" };

/** 显示计划的下次执行时间、固定版本和最近触发，管理操作按计划关联。 */
export function WorkflowScheduleCard({ plan, version, busy, onRun, onToggle, onRemove, onOpenRun }: {
  plan: WorkflowScheduleView;
  version?: number;
  busy: boolean;
  onRun: () => void;
  onToggle: () => void;
  onRemove: () => Promise<boolean>;
  onOpenRun: (id: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const active = plan.status === "active";
  const cadence = plan.weekday === null ? "每天" : `每${weekdays[plan.weekday]}`;
  const nextDate = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "short", timeZone: plan.timezone });
  const historyDate = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: plan.timezone });

  return <Card className="workflow-schedule-card" size="compact" role="article" aria-label={`${cadence} ${plan.time}`}>
    <div className="workflow-schedule-card-main">
      <div className="workflow-schedule-card-top">
        <div>
          <div className="workflow-schedule-cadence">{cadence} <span aria-hidden="true">·</span> {version === undefined ? "原发布版本" : `v${version}`}</div>
          <div className="workflow-schedule-clock">{plan.time}</div>
        </div>
        <AnimatedBadge size="sm" status={active ? "success" : "neutral"} icon={<span className="workflow-schedule-state-dot" />}>
          {active ? "启用中" : "已暂停"}
        </AnimatedBadge>
      </div>
      <div className="workflow-schedule-next" data-active={active}>
        <CalendarClock size={16} aria-hidden="true" />
        <div>
          {active ? <p>下次运行 <time dateTime={new Date(plan.nextFireAt).toISOString()}>{nextDate.format(plan.nextFireAt)}</time></p> : <p>恢复后按原计划运行</p>}
          <span>{plan.timezone}</span>
        </div>
      </div>
      {Object.keys(plan.inputs).length > 0 && <WorkspaceDisclosure className="workflow-schedule-inputs"
        label={<><Braces size={14} aria-hidden="true" />固定输入</>}>
        <pre>{JSON.stringify(plan.inputs, null, 2)}</pre>
      </WorkspaceDisclosure>}
    </div>

    {plan.history.length > 0 && <div className="workflow-schedule-history">
      <div className="workflow-schedule-history-title"><History size={14} aria-hidden="true" />最近触发</div>
      <ul aria-label="最近触发">
        {plan.history.map(({ scheduledAt, status, message, runId }, index) => <li key={runId ?? `${scheduledAt}-${index}`}>
          <span className="workflow-schedule-result-dot" data-status={status} aria-hidden="true" />
          <div className="workflow-schedule-history-entry">
            <span>{labels[status]}</span>
            <time dateTime={new Date(scheduledAt).toISOString()}>{historyDate.format(scheduledAt)}</time>
            {message && <small>{message}</small>}
          </div>
          {runId && <Button type="button" size="sm" variant="ghost" onClick={() => onOpenRun(runId)}>查看运行 <ArrowUpRight size={13} aria-hidden="true" /></Button>}
        </li>)}
      </ul>
    </div>}

    <div className="workflow-schedule-actions">
      {confirming ? <div className="workflow-schedule-confirm">
        <p>删除此计划？运行记录会保留。</p>
        <div>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => {
            void onRemove().then(removed => { if (removed) setConfirming(false); });
          }}>确认删除</Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>取消</Button>
        </div>
      </div> : <>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onRun}><Play size={14} aria-hidden="true" />立即运行</Button>
        <DropdownMenu>
          <DropdownMenuTrigger disabled={busy}>
            <Button type="button" size="icon" variant="ghost" aria-label="计划操作" disabled={busy}><Ellipsis size={17} aria-hidden="true" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onToggle}>{active ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}{active ? "暂停计划" : "恢复计划"}</DropdownMenuItem>
            <DropdownMenuItem tone="destructive" onSelect={() => setConfirming(true)}><Trash2 size={15} aria-hidden="true" />删除计划</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>}
    </div>
  </Card>;
}
