import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AgentBuilderModelStatus } from "./AgentBuilderModelStatus";
import type { AgentBuilderCatalog, AgentBuilderSession } from "@orbit/runtime-contracts";
const catalog: AgentBuilderCatalog = { models: [{ reference: "qa", name: "QA", capabilities: { tools: "unknown", configuration: "ready" } }], skills: [] };
it("声明能力与已测状态分开，不把未知、配置通过当作实时在线", () => {
  const html = renderToStaticMarkup(<AgentBuilderModelStatus catalog={catalog} modelId="qa" />);
  expect(html).toContain("工具：未知"); expect(html).toContain("尚未调用验证"); expect(html).toContain("上下文容量：未知"); expect(html).toContain("不会调用模型");
  const unsupported: AgentBuilderCatalog = { ...catalog, models: [{ ...catalog.models[0]!, capabilities: { tools: "unsupported", configuration: "ready", contextWindowTokens: 4096 } }] };
  expect(renderToStaticMarkup(<AgentBuilderModelStatus catalog={unsupported} modelId="qa" />)).toContain("无法用于配置助手");
});
it("最后调用结果按模型固定引用隔离；无工具成功时不标记工具已验证", () => {
  const plan = { name: "翻译", description: "", systemPrompt: "翻译", preferences: "", modelId: "qa", skillIds: [] };
  const turn = { id: "t1", sessionId: "s1", modelId: "other", requestFingerprint: "a".repeat(64), baseRevision: 0, status: "succeeded" as const, startedAt: 1, finishedAt: 2, committedRevision: 1, operations: [] };
  const session: AgentBuilderSession = { id: "s1", title: "QA", revision: 1, modelId: "qa", plan, messages: [], operations: [], agentId: "a1", createdAt: 1, updatedAt: 2, turns: [turn] };
  expect(renderToStaticMarkup(<AgentBuilderModelStatus catalog={catalog} modelId="qa" session={session} />)).toContain("尚未调用验证");
  const same = { ...session, turns: [{ ...turn, modelId: "qa" }] };
  const html = renderToStaticMarkup(<AgentBuilderModelStatus catalog={catalog} modelId="qa" session={same} />);
  expect(html).toContain("最近搭建成功"); expect(html).toContain("工具能力仍未验证"); expect(html).toContain("不是实时健康检测");
});
