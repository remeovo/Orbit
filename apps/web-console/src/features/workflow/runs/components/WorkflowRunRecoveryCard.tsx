import type { WorkflowDraft, WorkflowRunSnapshot } from "@orbit/workflow-core";
import { Button } from "../../../../components/beui/components/motion/button/base";

/** 两个运行入口共用的故障恢复说明和确认操作。 */
export function WorkflowRunRecoveryCard({ run, definition, disabled, pending, onRecover }: {
  run: WorkflowRunSnapshot;
  definition?: WorkflowDraft | null;
  disabled: boolean;
  pending?: boolean;
  onRecover: () => void;
}) {
  const nodeId = run.waiting?.nodeId;
  const failed = run.waiting?.recovery?.kind === "failed-step";
  const label = definition?.nodes.find(node => node.id === nodeId)?.label ?? nodeId;
  return <section aria-label={failed ? "失败步骤恢复" : "运行中断恢复"} className="grid gap-2 rounded-lg border border-border p-3 text-sm">
    <h3 className="font-semibold">{label ? (failed ? `「${label}」执行失败` : `在「${label}」中断`) : failed ? "步骤失败" : "运行中断"}</h3>
    <p>{failed ? "重试会沿用原运行和已保存的写入回执，从失败步骤继续。" : "继续原运行会保留已保存的结果。中断的步骤可能再次调用模型。"}</p>
    <div><Button variant="outline" size="sm" disabled={disabled} onClick={onRecover}>{pending ? "正在继续…" : failed ? "重试此步骤" : "继续运行"}</Button></div>
  </section>;
}
