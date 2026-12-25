import type { WorkflowRunMode, WorkflowRunStatus } from "@orbit/workflow-core";

/** 运行中心筛选和状态标签使用同一套名称。 */
export const runStatusLabels: Record<WorkflowRunStatus, string> = {
  queued: "排队中", running: "运行中", waiting: "等待处理", succeeded: "成功", failed: "失败", cancelled: "已取消",
};
export const runModeLabels: Record<WorkflowRunMode, string> = {
  production: "发布版本", draft: "草稿试跑", "node-test": "单节点试跑",
};

export const runDate = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

/** 正在执行的条目显示截至本次刷新的用时。 */
export function runDuration(start: number | undefined, end: number | undefined, now: number) {
  if (!start) return "—";
  const seconds = Math.max(0, Math.floor(((end ?? now) - start) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
  return `${Math.floor(seconds / 3600)} 小时 ${Math.floor(seconds / 60) % 60} 分`;
}
