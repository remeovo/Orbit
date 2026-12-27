import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { pathId, UsageError } from "./input.js";

/** 轮询同一条已持久化的评测，超时仍返回最后一次门禁结果。 */
export async function readEvaluationGate(api, id, wait) {
  const seconds = wait === undefined ? 0 : Number(wait);
  if (wait !== undefined && (!/^\d+$/.test(wait) || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 14400)) {
    throw new UsageError("--wait 须为 1 至 14400 秒的整数。");
  }
  const path = `evaluations/${pathId(id)}/gate`;
  const deadline = performance.now() + seconds * 1000;
  let result = await api(path);
  while (result.data?.gate === "pending") {
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await setTimeout(Math.min(1000, remaining));
    if (performance.now() >= deadline) break;
    result = await api(path);
  }
  return result;
}
