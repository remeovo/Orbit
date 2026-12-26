import { noopObserve } from "@mastra/core/tools";
import { expect, it, vi } from "vitest";
import { BuilderOperations } from "../../../../src/mastra/builder/builder-operations.js";
import { builderWorkflowToolSchema } from "../../../../src/mastra/builder/builder-workflow-schema.js";
import { createBuilderWorkflowTool } from "../../../../src/mastra/builder/builder-workflow-tool.js";
import { builderWorkflowFixture } from "../../../fixtures/builder-workflow-design.js";

it("设计明确声明公开输入是否必填，允许明确的可选参数", async () => {
  const plan = builderWorkflowFixture();
  const start = plan.draft.nodes[0];
  if (start?.kind !== "builtin" || start.type !== "start") throw new Error("missing start");
  start.config.inputs.push({ id: "urgent", name: "紧急标记", dataType: "boolean" });
  const journal = new BuilderOperations("turn", () => {}, new AbortController().signal);
  const save = vi.fn();
  const tool = createBuilderWorkflowTool(journal, { models: [{ reference: "fixture/test-model", name: "测试模型" }], skills: [] }, save);
  const invoke = (toolCallId: string) => tool.execute!(builderWorkflowToolSchema.parse({ design: plan }), {
    agent: { agentId: "builder", toolCallId, messages: [], suspend: async () => {} }, observe: noopObserve,
  });
  await expect(invoke("omitted")).resolves.toMatchObject({ ok: false, error: expect.stringContaining("urgent") });
  expect(save).not.toHaveBeenCalled();
  start.config.inputs[1]!.required = false;
  await expect(invoke("optional")).resolves.toMatchObject({ ok: true });
  expect(save).toHaveBeenCalledOnce();
});
