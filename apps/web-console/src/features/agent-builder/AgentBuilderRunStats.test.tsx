import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AgentBuilderRunStats } from "./AgentBuilderRunStats";
import type { AgentBuilderTurn } from "@orbit/runtime-contracts";
const turn: AgentBuilderTurn = { id: "t1", sessionId: "s1", modelId: "qa", requestFingerprint: "a".repeat(64), baseRevision: 0, status: "failed", startedAt: 1000, finishedAt: 4200, error: { code: "BUILDER_TIMEOUT", message: "超时" } };
it("结束原因和耗时明确，旧数据或未收用量不展示零消耗", () => {
  const html = renderToStaticMarkup(<AgentBuilderRunStats turn={turn} />);
  expect(html).toContain("3.2"); expect(html).toContain("执行超时"); expect(html).toContain("不能据此判断零消耗");
  expect(html).not.toContain("输入 0");
});
it("已知和未知分开，摘要与生成分别展示，预留不冒充账单", () => {
  const html = renderToStaticMarkup(<AgentBuilderRunStats turn={{ ...turn, progress: { generation: { calls: 2, completedCalls: 1, knownUsageCalls: 1, inputTokens: 30, outputTokens: 8 }, summary: { calls: 1, completedCalls: 1, knownUsageCalls: 0 }, reservedTokens: 10000, contextWindowTokens: 16000 } }} />);
  expect(html).toContain("主模型"); expect(html).toContain("记忆归纳"); expect(html).toContain("1 次用量未知"); expect(html).toContain("不是实际消耗或费用"); expect(html).toContain("不包含 SDK 内部网络重试");
});
