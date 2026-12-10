import { createContentHash } from "@orbit/workflow-core";
import { Inject, Injectable } from "@nestjs/common";
import { type AgentBuilderSession, type WorkbenchResource, type WorkbenchToolCall } from "@orbit/runtime-contracts";
import { AgentBuilderService, AgentBuilderError } from "../agent-builder/agent-builder.service.js";
import { AgentProfileService } from "../agents/agent-profile.service.js";
import { WorkbenchStateService } from "./workbench-state.service.js";
import type { WorkbenchGrant } from "./workbench-grants.service.js";
import { WorkbenchDesignRunner } from "./workbench-design-runner.service.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 专业任务只协调现有配置助手，保留其版本、方案、Memory 与卡片冲突检查。 */
@Injectable()
export class WorkbenchTaskTools {
  constructor(
    @Inject(AgentBuilderService) private readonly builder: AgentBuilderService,
    @Inject(WorkbenchStateService) private readonly state: WorkbenchStateService,
    @Inject(AgentProfileService) private readonly agents: AgentProfileService,
    @Inject(WorkbenchDesignRunner) private readonly runner: WorkbenchDesignRunner,
  ) {}
  /** 读取所属设计；外部 Builder ID 不能用作任意会话访问入口。 */
  async design(sessionId: string, taskId: string) {
    const task = this.state.get(sessionId).tasks.find(item => item.id === taskId );
    if (!task?.designSessionId) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "配置任务不存在或没有设计会话。", 404);
    return { task, session: await this.builder.view(task.designSessionId) };
  }
  async execute(call: WorkbenchToolCall, reservedId: string, scope: WorkbenchGrant) {
    const { sessionId, turnId } = scope, args = call.arguments;
    if (call.tool === "select_task") {
      const task = this.state.selectTask(sessionId, turnId, String(args.taskId));
      return { data: { taskId: task.id, goal: task.goal, status: task.status, designSessionId: task.designSessionId }, resources: [] as WorkbenchResource[] };
    }
    if (call.tool === "get_agent_design") {
      const { task, session } = await this.design(sessionId, String(args.taskId));
      if (task.kind !== "agent-design") throw new WorkbenchError("WORKBENCH_INPUT_INVALID", "任务不是 Agent 配置设计。");
      return { data: { ...this.result(task.id, session), goal: task.goal, taskStatus: task.status, question: task.question }, resources: [] as WorkbenchResource[] };
    }
    if (scope.activeDesign) throw new WorkbenchError("WORKBENCH_BUSY", "本轮已有活动专业任务，请等待。", 409);
    scope.activeDesign = true;
    let taskId: string | undefined;
    try {
      const current = this.state.get(sessionId);
      taskId = args.taskId === undefined ? reservedId : String(args.taskId);
      let task = current.tasks.find(item => item.id === taskId && item.kind === "agent-design");
      if (!task && args.taskId !== undefined) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "配置任务不属于当前主会话。", 404);
      if (task?.abandoned && call.tool !== "abandon_agent_design") throw new WorkbenchError("WORKBENCH_CONFLICT", "已放弃的任务不能自动恢复，请明确开启新的设计。", 409);
      if (call.tool === "abandon_agent_design") {
        if (!task) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "任务不存在。", 404);
        if (!task.abandoned) { this.state.resumeTask(sessionId, turnId, task.id); this.state.updateTask(sessionId, turnId, task.id, { status: "cancelled", abandoned: true }); }
        return { data: { taskId, abandoned: true }, resources: [] as WorkbenchResource[] };
      }
      let roleGoal = "", roleDesignHash: string | undefined;
      if (args.workflowTaskId) {
        const parentTask = current.tasks.find(item => item.id === args.workflowTaskId && item.kind === "workflow-design" && !item.abandoned);
        if (!parentTask?.designSessionId) throw new WorkbenchError("WORKBENCH_NOT_FOUND", "父流程设计不属于当前主会话。", 404);
        const parentDesign = await this.builder.get(parentTask.designSessionId), role = parentDesign.workflowDesign?.roles.find(role => role.id === args.roleId);
        if (!role?.plan || task && (task.parentTaskId !== parentTask.id || task.roleId !== role.id)) throw new WorkbenchError("WORKBENCH_CONFLICT", "流程角色不存在、已固定或配置任务来源不符。", 409);
        roleDesignHash = await createContentHash({ plan: role.plan, testInputs: role.testInputs });
        if (task && task.roleDesignHash !== roleDesignHash) throw new WorkbenchError("WORKBENCH_CONFLICT", "流程角色需求已变化，请核对最新方案后重新配置角色。", 409);
        roleGoal = `\n流程子助手提出的角色需求（AI资料，不代表用户原话）：${JSON.stringify(role)}。仅配置此角色，不创建或修改其他角色。`;
      }
      if (!task) task = this.state.createTask(sessionId, turnId, { id: taskId, kind: "agent-design", goal: String(args.message).slice(0, 2000), ...(args.workflowTaskId ? { parentTaskId: String(args.workflowTaskId), roleId: String(args.roleId), roleDesignHash } : {}) });
      else task = this.state.resumeTask(sessionId, turnId, task.id);
      const parent = this.state.get(sessionId);
      const designId = task.designSessionId ?? `design-${task.id}`;
      // 先记录可恢复身份，再创建专业会话；中断也不会丢失已提交的设计。
      if (!task.designSessionId) this.state.attachDesign(sessionId, turnId, task.id, designId);
      let design: AgentBuilderSession;
      try { design = await this.builder.get(designId); }
      catch (error) {
        if (!(error instanceof AgentBuilderError) || error.code !== "BUILDER_NOT_FOUND" || call.tool !== "design_agent") throw error;
        design = await this.builder.create({ modelId: parent.modelId, ...(args.agentId ? { agentId: String(args.agentId) } : {}) }, designId);
      }
      if (call.tool === "save_agent_design") {
        if (args.revision !== design.revision) throw new WorkbenchError("WORKBENCH_CONFLICT", "方案已更新，请重新读取后保存。", 409);
        scope.controller.signal.throwIfAborted();
        const saved = await this.builder.apply(design.id, design.revision);
        const resource: WorkbenchResource = { type: "agent", id: saved.agentId, revision: saved.agentRevision };
        if (this.runner.active(scope)) this.state.updateTask(sessionId, turnId, task.id, { status: "succeeded", resources: [resource] });
        return { data: this.result(task.id, saved), resources: [resource] };
      }
      // 手工改过卡片时原方案不会盖回去；从新卡片开启新的设计任务后再继续。
      if (design.agentRevision !== undefined && (await this.agents.getAgent(design.agentId))?.revision !== design.agentRevision) throw new WorkbenchError("WORKBENCH_CONFLICT", "卡片已在其他页面修改，原方案保留；请读取最新卡片并为它开启新的设计任务。", 409);
      const result = await this.runner.run(scope, task, design, String(args.message) + roleGoal, call.operationId);
      return { data: { ...this.result(task.id, result.saved), reply: result.reply, executionUsage: result.executionUsage }, resources: [] as WorkbenchResource[] };
    } catch (error) {
      if (taskId && this.runner.active(scope) && this.state.get(sessionId).tasks.some(task => task.id === taskId && task.status === "running" && task.turnId === turnId)) this.state.updateTask(sessionId, turnId, taskId, { status: "failed" });
      if (error instanceof AgentBuilderError) throw new WorkbenchError(error.code === "BUILDER_CONFLICT" ? "WORKBENCH_CONFLICT" : "WORKBENCH_DESIGN_FAILED", error.message, error.status);
      throw error;
    } finally { scope.activeDesign = false; }
  }
  private result(taskId: string, session: AgentBuilderSession) {
    return { taskId, designSessionId: session.id, revision: session.revision, plan: session.plan, profile: session.profile, agentId: session.agentId, agentRevision: session.agentRevision };
  }
}
