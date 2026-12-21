import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AgentBuilderPlan } from "./AgentBuilderPlan";
import type { AgentBuilderSession } from "@orbit/runtime-contracts";
const plan = { name: "翻译", description: "说明", systemPrompt: "翻译英文", preferences: "简洁", modelId: "qa", skillIds: [] };
const session: AgentBuilderSession = { id: "s1", title: "翻译", revision: 2, modelId: "qa", plan, messages: [], operations: [], agentId: "a1", createdAt: 1, updatedAt: 2, planSources: { name: { kind: "manual", revision: 2, at: 2 }, preferences: { kind: "ai", revision: 1, at: 1, turnId: "t1", requirement: { messageId: "t1", quote: "简洁" } } } };
function render(next = plan) { return renderToStaticMarkup(<AgentBuilderPlan plan={next} session={session} catalog={{ models: [{ reference: "qa", name: "QA" }], skills: [] }} disabled={false} dirty={next !== plan} onChange={vi.fn()} onSave={vi.fn()} onDiscard={vi.fn()} onApply={vi.fn()} onOpen={vi.fn()} />); }
it("字段分别展示真实来源，人工未保存时不沿用原 AI 来源标签", () => {
  const html = render(); expect(html).toContain("人工修改"); expect(html).toContain("引用用户要求 · AI 整理"); expect(html).toContain("来源未记录");
  const changed = render({ ...plan, preferences: "正式" }); expect(changed).toContain("人工修改 · 未保存"); expect(changed).not.toContain("引用用户要求 · AI 整理");
});
