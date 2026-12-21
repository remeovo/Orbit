import { useEffect, useState } from "react";
import { BUILDER_RUN_LIMITS, builderEndReason, type AgentBuilderTurn, type BuilderPhaseUsage } from "@orbit/runtime-contracts";
const reasons = { completed: "完成", cancelled: "主动停止或连接取消", interrupted: "服务重启中断", timeout: "执行超时", step_limit: "模型步骤达到上限", tool_limit: "工具次数达到上限", resource_limit: "累计资源预算达到上限", context_limit: "上下文超出预算", output_limit: "输出超限或截断", configuration: "配置需要调整或确认", save_failed: "方案保存失败", model_failed: "模型或归纳调用失败", execution_failed: "执行或结果校验失败" };
function PhaseUsage({ label, usage }: { label: string; usage: BuilderPhaseUsage }) {
  const unknown = usage.calls - usage.knownUsageCalls;
  return <p>{label}：{usage.calls} 次模型步骤 · {usage.completedCalls} 次已结束{usage.knownUsageCalls ? ` · 已知输入 ${usage.inputTokens?.toLocaleString()} / 输出 ${usage.outputTokens?.toLocaleString()} tokens` : ""}{unknown ? ` · ${unknown} 次用量未知` : usage.calls === 0 ? " · 未开始调用" : ""}</p>;
}
/** 耗时由产品回合时间计算；已知 token 与未知请求分开，预留预算不冒充账单。 */
export function AgentBuilderRunStats({ turn }: { turn: AgentBuilderTurn }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (turn.status !== "running") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [turn.id, turn.status]);
  const duration = Math.max(0, (turn.finishedAt ?? now) - turn.startedAt);
  const reason = turn.endReason ?? builderEndReason(turn.status, turn.error?.code);
  return <details className="ab-run-stats"><summary>{(duration / 1000).toFixed(1)} 秒 · {reason ? reasons[reason] : "执行中"} · 运行用量</summary>
    {turn.progress ? <><PhaseUsage label="主模型" usage={turn.progress.generation} /><PhaseUsage label="记忆归纳" usage={turn.progress.summary} /><p>累计估算 token 预留：{turn.progress.reservedTokens.toLocaleString()} / {BUILDER_RUN_LIMITS.maxReservedTokens.toLocaleString()}；按每次输入估算与输出上限累加，不是实际消耗或费用。</p></> : <p>尚未收到运行用量记录；不能据此判断零消耗。</p>}
    <p>工具调用：{turn.operations?.length ?? 0} / {BUILDER_RUN_LIMITS.maxToolCalls}；单轮时限 {BUILDER_RUN_LIMITS.timeoutMs / 1000} 秒，主模型最多 {BUILDER_RUN_LIMITS.maxSteps} 步，归纳最多 {BUILDER_RUN_LIMITS.maxSummaryCalls} 次。</p>
    <p>步骤统计不包含 SDK 内部网络重试；未返回用量、失败或中断请求可能仍有消耗。停止后只保留已接收的统计，完整结果校验通过才保存方案。</p>
  </details>;
}
