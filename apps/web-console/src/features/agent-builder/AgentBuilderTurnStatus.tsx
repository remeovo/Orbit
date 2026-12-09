import { AgentBuilderRunStats } from "./AgentBuilderRunStats";
import type { AgentBuilderTurn } from "@orbit/runtime-contracts";

const labels = { running: "设计进行中", succeeded: "方案已保存", failed: "本轮失败", cancelled: "本轮已停止", interrupted: "服务重启，本轮中断" };
/** 显示持久化回合状态；工具执行或 HTTP 成功不能替代提交结果。 */
export function AgentBuilderTurnStatus({ turn, recovering, onRefresh, currentRevision, mode = "agent" }: { mode?: "agent" | "workflow"; currentRevision?: number; turn?: AgentBuilderTurn | null; recovering?: boolean; onRefresh: () => void }) {
  if (!turn && !recovering) return null;
  return <div className="ab-turn-status" role="status" data-turn-status={recovering ? "unknown" : turn?.status}>
    <div><strong>{recovering ? "正在核对本轮状态" : turn ? labels[turn.status] : "状态待确认"}</strong>
      <span>{recovering ? "连接异常，核对完成前不会重复发送。" : turn?.status === "running" ? "停止后以服务端确认的终态为准。" : turn?.status === "succeeded" ? `最后成功回合 r${turn.committedRevision} 已持久化${currentRevision !== undefined ? `；当前方案 r${currentRevision}` : ""}；${mode === "workflow" ? "生成流程草稿仍需独立验证角色。" : "保存到卡片仍需单独确认。"}` : "原方案与成功历史保留，重试需主动发送新回合。"}</span>
      {turn ? <AgentBuilderRunStats turn={turn} /> : null}
      {turn?.error ? <small>{turn.error.code} · {turn.error.message}</small> : null}</div>
    <button type="button" className="btn btn-ghost btn-sm" onClick={onRefresh}>刷新状态</button>
  </div>;
}
