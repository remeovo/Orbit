import type { EvaluationArm, EvaluationResult, ModelConnectionCatalog } from "@orbit/runtime-contracts";
import type { AnimatedBadgeStatus } from "../../components/beui/components/motion/animated-badge";

export const armNames = { control: "无 Skill", baseline: "基线", candidate: "候选" };
const labels = { queued: "排队", running: "运行中", passed: "通过", failed: "断言失败", execution_error: "执行异常", scoring_error: "评分异常", cancelled: "已取消" };
export const resultTones: Record<EvaluationResult["status"], AnimatedBadgeStatus> = {
  queued: "neutral", running: "loading", passed: "success", failed: "danger", execution_error: "warning", scoring_error: "warning", cancelled: "neutral",
};

/** 提取用户可读的用例结果，保留模型输出契约失败的单独标识。 */
export function resultLabel(result: EvaluationResult) {
  return result.status === "failed" && !result.checks?.length ? "输出契约不符" : labels[result.status];
}

/** 只识别固定模型引用，避免把旧版本误标成已编辑的当前连接。 */
export function evaluationModelLabel(arm: EvaluationArm, catalog?: ModelConnectionCatalog) {
  const id = arm.modelId;
  if (!id || !id.startsWith("connection:")) return id;
  const connection = [...(catalog?.connections ?? []), ...(catalog?.deletedConnections ?? [])].find(item => item.reference === id);
  return connection?.modelId ?? "已保存的模型连接";
}
