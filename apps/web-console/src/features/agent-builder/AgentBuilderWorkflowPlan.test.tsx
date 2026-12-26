import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AgentBuilderWorkflowPlan } from "./AgentBuilderWorkflowPlan";
import { builtinNodeRegistry, type WorkflowDraft } from "@orbit/workflow-core";
import type { AgentBuilderSession } from "@orbit/runtime-contracts";
it("空设计强调协作和角色验证，不展示可直接运行的假成果", () => {
  const html = renderToStaticMarkup(<AgentBuilderWorkflowPlan session={null} busy={false} onReload={async () => {}} />);
  expect(html).toContain("先确定流程，再补齐角色"); expect(html).not.toContain("生成可编辑");
});
it("未读取真实验证结果前不允许生成，角色职责和测试输入可检查", () => {
  const session: AgentBuilderSession = { id: "s", mode: "workflow", title: "翻译", revision: 1, agentId: "reserved", modelId: "qa", plan: { name: "", description: "", systemPrompt: "", preferences: "", modelId: "qa", skillIds: [] }, messages: [], operations: [], createdAt: 1, updatedAt: 1,
    workflowDesign: { roles: [{ id: "translator", purpose: "翻译", plan: { name: "译者", description: "", systemPrompt: "只翻译", preferences: "简洁中文", modelId: "qa", skillIds: [] }, testInputs: { text: "Orbit 120" } }], draft: { id: "design", schemaVersion: 2, name: "翻译工作流", summary: "翻译", revision: 0, createdAt: 1, updatedAt: 1, nodes: [], edges: [] }, openQuestions: ["确认语言方向"] } };
  const html = renderToStaticMarkup(<AgentBuilderWorkflowPlan session={session} busy={false} onReload={async () => {}} />);
  expect(html).toContain("确认语言方向"); expect(html).toContain("Orbit 120"); expect(html).toContain("角色配置与测试输入");
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>生成可编辑 Workflow 草稿/);
});
it("主助手托管方案只提供配置委派入口，不绕过任务直接创建或试跑角色", () => {
  const session: AgentBuilderSession = { id: "s", mode: "workflow", title: "流程", revision: 1, agentId: "reserved", modelId: "qa", plan: { name: "", description: "", systemPrompt: "", preferences: "", modelId: "qa", skillIds: [] }, messages: [], operations: [], createdAt: 1, updatedAt: 1,
    workflowDesign: { roles: [{ id: "translator", purpose: "翻译", plan: { name: "译者", description: "", systemPrompt: "翻译", preferences: "简洁", modelId: "qa", skillIds: [] }, testInputs: { text: "Orbit 120" } }], draft: { schemaVersion: 2, id: "d", name: "翻译流程", summary: "", revision: 0, createdAt: 1, updatedAt: 1, nodes: [], edges: [] }, openQuestions: [] } };
  const html = renderToStaticMarkup(<AgentBuilderWorkflowPlan session={session} busy={false} onReload={async () => {}} managed onMaterialize={async () => true} onConfigureRole={async () => true} />);
  expect(html).toContain("通过主助手配置 译者"); expect(html).not.toContain("创建角色草稿</button>"); expect(html).not.toContain(">独立试跑</button>");
  expect(html).toContain("高级细调设计 JSON");
});

it("按条件出口分别标出目标，保留每个后续节点的实际连接", () => {
  const condition = builtinNodeRegistry.get("condition")!;
  const template = builtinNodeRegistry.get("template")!;
  const config = condition.createDefaultConfig();
  const templateConfig = template.createDefaultConfig();
  const position = { x: 0, y: 0 };
  const draft: WorkflowDraft = {
    id: "draft", schemaVersion: 2, name: "出货分流", summary: "", revision: 0, createdAt: 0, updatedAt: 0,
    nodes: [
      { id: "route", kind: "builtin", type: "condition", label: "是否加急", version: condition.version, position, config, ports: condition.createPorts(config) },
      { id: "urgent", kind: "builtin", type: "template", label: "术语翻译", version: template.version, position, config: templateConfig, ports: template.createPorts(templateConfig) },
      { id: "regular", kind: "builtin", type: "template", label: "数量核对", version: template.version, position, config: templateConfig, ports: template.createPorts(templateConfig) },
    ],
    edges: [
      { id: "yes", source: { nodeId: "route", portId: "true" }, target: { nodeId: "urgent", portId: "in" }, status: "valid" },
      { id: "no", source: { nodeId: "route", portId: "false" }, target: { nodeId: "regular", portId: "in" }, status: "valid" },
    ],
  };
  const session: AgentBuilderSession = {
    id: "s", mode: "workflow", title: "出货分流", revision: 1, agentId: "reserved", modelId: "qa",
    plan: { name: "", description: "", systemPrompt: "", preferences: "", modelId: "qa", skillIds: [] },
    messages: [], operations: [], createdAt: 0, updatedAt: 0,
    workflowDesign: { roles: [], draft, openQuestions: [] },
  };
  const html = renderToStaticMarkup(<AgentBuilderWorkflowPlan session={session} busy={false} onReload={async () => {}} />);
  expect(html).toContain("<li>是 → 术语翻译</li><li>否 → 数量核对</li>");
});
