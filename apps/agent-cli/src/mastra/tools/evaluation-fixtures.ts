import { createTool } from "@mastra/core/tools";
import type { AgentExecutionContext, EvaluationToolFixture } from "@orbit/runtime-contracts";
import { missingEvaluationToolFixture } from "@orbit/runtime-contracts";
import { z } from "zod";

export const evaluationFixturesContextKey = "orbitEvaluationToolFixtures";

/** Build fixture-only tools. The cached handlers read data from the current run. */
export function createEvaluationTools(command: AgentExecutionContext, fixtures: EvaluationToolFixture[]) {
  const missing = missingEvaluationToolFixture(command.policy.allowedToolIds, fixtures);
  if (missing) throw new Error(`评测缺少工具 ${missing} 的夹具。`);
  const allowed = new Set(command.policy.allowedToolIds);
  return Object.fromEntries(fixtures.filter(fixture => allowed.has(fixture.toolId)).map(({ toolId, description }) => [toolId, createTool({
    id: toolId,
    description,
    inputSchema: z.record(z.unknown()),
    execute: async (_args, context) => {
      const current = (context.requestContext.get(evaluationFixturesContextKey) as EvaluationToolFixture[] | undefined)
        ?.find(fixture => fixture.toolId === toolId);
      if (!current) throw new Error(`本次评测没有工具 ${toolId} 的夹具。`);
      return structuredClone(current.output);
    },
  })]));
}
