import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AgentBuilderPlanChanges } from "./AgentBuilderPlanChanges";
import { AgentBuilderConflict } from "./AgentBuilderConflict";
const plan = { name: "翻译", description: "", systemPrompt: "翻译英文", preferences: "简洁", modelId: "qa", skillIds: [] };
const session = { id: "s1", title: "设计", revision: 1, modelId: "qa", plan, messages: [], operations: [], agentId: "a1", createdAt: 1, updatedAt: 1 };
it("记录区包含人工与 AI 修改并展示差异，旧数据不补造可撤销记录", () => {
  expect(renderToStaticMarkup(<AgentBuilderPlanChanges session={session} disabled={false} onUndo={vi.fn()} />)).toBe("");
  const changed = { id: "plan-r1", kind: "ai" as const, revision: 1, at: 1, turnId: "t1", before: plan, after: { ...plan, name: "<script>" } };
  const html = renderToStaticMarkup(<AgentBuilderPlanChanges session={{ ...session, plan: changed.after, planChanges: [changed] }} disabled={false} onUndo={vi.fn()} />);
  expect(html).toContain("撤销最近一次方案修改"); expect(html).toContain("AI 修改"); expect(html).toContain("修改前"); expect(html).toContain("修改后"); expect(html).not.toContain("<script>");
});
it("同字段冲突列出双方内容，不默认选边；无同字段冲突时可合并", () => {
  const props = { base: plan, local: { ...plan, name: "本地" }, latest: { ...session, plan: { ...plan, name: "远端" } }, disabled: false, onResolve: vi.fn(), onRefresh: vi.fn() };
  const html = renderToStaticMarkup(<AgentBuilderConflict {...props} />);
  expect(html).toContain("保留本地名称"); expect(html).toContain("使用最新名称"); expect(html).not.toContain("checked"); expect(html).toContain('disabled=""');
  expect(renderToStaticMarkup(<AgentBuilderConflict {...props} latest={{ ...session, plan: { ...plan, description: "远端说明" } }} />)).toContain("没有同字段冲突");
});
