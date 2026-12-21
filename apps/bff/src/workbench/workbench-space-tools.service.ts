import { Inject, Injectable } from "@nestjs/common";
import type { WorkbenchToolCall } from "@orbit/runtime-contracts";
import { AgentSpaceError } from "../agent-spaces/agent-space-access.js";
import { AgentSpaceRuns } from "../agent-spaces/agent-space-runs.js";
import type { WorkbenchGrant } from "./workbench-grants.service.js";
import { WorkbenchRepository } from "./workbench.repository.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 空间、版本和文件均来自本轮用户选择及服务端会话。 */
@Injectable()
export class WorkbenchSpaceTools {
  constructor(@Inject(WorkbenchRepository) private readonly repository: WorkbenchRepository,
    @Inject(AgentSpaceRuns) private readonly runs: AgentSpaceRuns) {}

  async execute(call: WorkbenchToolCall, { scope, reservedId }: { scope: WorkbenchGrant; reservedId: string }) {
    const session = this.repository.session(scope.sessionId);
    const turn = this.repository.turn(scope.sessionId, scope.turnId);
    if (call.tool !== "run_space_csv" || !session.workspaceId || !turn.spaceRun) {
      throw new WorkbenchError("WORKBENCH_FORBIDDEN", "本轮没有工作区运行授权。", 403);
    }
    try {
      const run = await this.runs.startFromConversation(session.workspaceId, { ...turn.spaceRun, task: turn.message, requestId: reservedId },
        { sessionId: session.id, turnId: turn.id, signal: scope.controller.signal });
      if (run.status === "failed") throw new WorkbenchError("WORKBENCH_SPACE_RUN_FAILED", `工作区运行失败（${run.error ?? "SPACE_RUN_FAILED"}）。`, 422);
      const reply = run.status === "waiting" ? "已提交删除申请，等待在「工作区资料」中审批。" : "报表已保存到「工作区资料」，可以下载或在同一工作区的新对话中复用。";
      return { data: { workspaceId: session.workspaceId, runId: run.id, reply }, resources: [] };
    } catch (error) {
      if (error instanceof AgentSpaceError) throw new WorkbenchError("WORKBENCH_SPACE_RUN_FAILED", error.message, error.status);
      throw error;
    }
  }
}
