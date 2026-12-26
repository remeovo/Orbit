import { Inject, Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import { BUILDER_RUN_LIMITS, WORKBENCH_RUN_LIMITS, type AgentBuilderSession, type AgentBuilderEvent, type BuilderRunProgress, type WorkbenchTask } from "@orbit/runtime-contracts";
import { AgentBuilderService } from "../agent-builder/agent-builder.service.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import type { WorkbenchGrant } from "./workbench-grants.service.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 两类专业设计共用调用限制、取消和来源规则；不承担 Agent 或 Workflow 业务写入。 */
@Injectable()
export class WorkbenchDesignRunner {
  constructor(@Inject(AgentBuilderService) private readonly builder: AgentBuilderService, @Inject(WorkbenchStateService) private readonly state: WorkbenchStateService) {}
  active(scope: WorkbenchGrant) { return !scope.controller.signal.aborted && this.state.getTurn(scope.sessionId, scope.turnId).status === "running"; }
  async run(scope: WorkbenchGrant, task: WorkbenchTask, design: AgentBuilderSession, goal: string, operationId: string) {
    const main = scope.mainProgress;
    if (!main) throw new WorkbenchError("WORKBENCH_LIMIT", "父回合预算尚未确认，不能启动子模型。", 429);
    const workflowDesign = task.kind === "workflow-design";
    const remaining = {
      maxModelCalls: WORKBENCH_RUN_LIMITS.maxModelCalls - main.generation.calls - main.summary.calls - scope.childUsage.calls - 1,
      // Workflow 功能验收期间沿用 Builder 自身上限，暂不从主回合分配累计 Token 配额。
      maxReservedTokens: workflowDesign ? BUILDER_RUN_LIMITS.maxReservedTokens
        : WORKBENCH_RUN_LIMITS.maxReservedTokens - main.reservedTokens - scope.childUsage.reservedTokens - WORKBENCH_RUN_LIMITS.maxContextTokens,
      maxToolCalls: WORKBENCH_RUN_LIMITS.maxToolCalls - scope.calls - scope.childUsage.toolCalls,
    };
    if (remaining.maxModelCalls < 1 || remaining.maxReservedTokens < 4096 || remaining.maxToolCalls < 1) throw new WorkbenchError("WORKBENCH_LIMIT", "本轮剩余额度不足以启动专业设计，请分步完成。", 429);
    let progress: BuilderRunProgress | undefined, operations = 0;
    const observe = (event: AgentBuilderEvent) => {
      if (event.type === "progress") { progress = event.progress; if (this.active(scope)) this.state.designProgress(scope.sessionId, scope.turnId, task.id, progress); }
      if (event.type === "operation") operations++;
    };
    try {
      const turnId = createHash("sha256").update(`${scope.turnId}:${operationId}`).digest("hex");
      await this.builder.turn(design.id, { revision: design.revision, modelId: this.state.get(scope.sessionId).modelId, turnId, message: this.state.getTurn(scope.sessionId, scope.turnId).message }, observe, scope.controller.signal, remaining, goal);
    } finally {
      if (progress) {
        scope.childUsage.calls += progress.generation.calls + progress.summary.calls;
        if (!workflowDesign) scope.childUsage.reservedTokens += progress.reservedTokens;
      }
      scope.childUsage.toolCalls += operations;
    }
    const saved = await this.builder.get(design.id), reply = saved.messages.at(-1)?.content ?? "方案已更新，请查看并继续确认。";
    if (this.active(scope)) this.state.updateTask(scope.sessionId, scope.turnId, task.id, { status: "awaiting_user", question: reply.slice(0, 2000), ...(progress ? { progress } : {}) });
    return { saved, reply, executionUsage: { ...scope.childUsage } };
  }
}
