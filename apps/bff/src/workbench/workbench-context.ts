import { parseBuilderMemory, parseBuilderContextSnapshot, isWorkbenchContextError, type WorkbenchOperation, type WorkbenchSession, type WorkbenchTurn, type WorkbenchRuntimeInput, type WorkbenchRuntimeEvent } from "@orbit/runtime-contracts";
import { WorkbenchError } from "./workbench.errors.js";

/** 用完整回复与已确认的恢复回执构建增量历史，保留继续任务所需的用户原文。 */
export function workbenchHistory(session: WorkbenchSession, turns: WorkbenchTurn[], active: WorkbenchTurn): WorkbenchRuntimeInput["history"] {
  const completed = turns.filter(turn => turn.ordinal < active.ordinal && turn.reply && (turn.status === "succeeded" || turn.status === "failed" && (isWorkbenchContextError(turn.error?.code) || turn.error?.code === "WORKBENCH_MODEL_FAILED")));
  const covered = session.memory?.coveredThroughMessageId;
  const index = covered ? completed.findIndex(turn => `w${turn.ordinal}-assistant` === covered) : -1;
  if (covered && index < 0) throw new WorkbenchError("WORKBENCH_CONTEXT_INVALID", "记忆游标不属于已回复历史，原文仍保留。");
  return completed.slice(index + 1).map(({ ordinal, message, reply }) => ({ ordinal, message, reply: reply! }));
}

/** 只用当前回合的持久化回执构建后续指引，全部步骤的执行状态保留在操作记录中。 */
export function workbenchContextReply(operations: WorkbenchOperation[]) {
  const completed = operations.filter(operation => operation.status === "succeeded");
  const resources = completed.flatMap(operation => operation.resources);
  if (resources.some(resource => resource.type === "run")) return "已记录本次运行。你可以打开运行结果查看当前状态。";
  const cardSaved = completed.some(operation => ["save_agent_design", "create_agent", "update_agent"].includes(operation.tool)
    && operation.resources.some(resource => resource.type === "agent"));
  if (cardSaved) return "Agent 卡片已保存。你可以打开卡片检查配置和试跑。";
  if (resources.some(resource => resource.type === "workflow")) return "Workflow 已关联到本次会话。你可以打开画布查看。";
  if (completed.some(operation => operation.tool === "design_agent" && operation.result?.plan)) return "配置方案已保存。你可以打开「查看方案」，确认后创建 Agent 草稿。";
  if (completed.some(operation => operation.tool === "design_workflow" && operation.result?.design)) return "Workflow 方案已保存。你可以打开「查看方案」继续。";
  return "这一步暂时未完成。刚才的消息已保留，你可以在当前会话继续。";
}

/** 原文来源、完整覆盖、预算和修订一起验证；候选摘要不能代替产品配置或跨会话落盘。 */
export function validateWorkbenchContext(session: WorkbenchSession, turn: WorkbenchTurn, history: WorkbenchRuntimeInput["history"], result: Extract<WorkbenchRuntimeEvent, { type: "result" }>) {
  const fail = () => { throw new WorkbenchError("WORKBENCH_CONTEXT_INVALID", "主会话摘要、来源或上下文记录无效，原文仍保留。", 502); };
  if (!result.contextSnapshot) return fail();
  const snapshot = parseBuilderContextSnapshot(result.contextSnapshot);
  const memory = result.memory ? parseBuilderMemory(result.memory) : undefined;
  if (snapshot.sessionRevision !== turn.baseRevision + 1 || snapshot.summaryCalls !== result.progress.summary.calls
    || result.progress.summary.calls !== result.progress.summary.completedCalls
    || snapshot.contextWindowTokens !== result.progress.contextWindowTokens
    || snapshot.memoryRevision !== (memory?.revision ?? 0) || snapshot.coveredThroughMessageId !== memory?.coveredThroughMessageId) return fail();
  const original = session.memory;
  const changed = JSON.stringify(memory) !== JSON.stringify(original);
  const boundary = memory && memory.coveredThroughMessageId !== original?.coveredThroughMessageId
    ? history.findIndex(pair => `w${pair.ordinal}-assistant` === memory.coveredThroughMessageId) : -1;
  // 摘要调用可能未被采用，只有实际覆盖新回合的摘要推进记忆修订。
  const revisionDelta = (memory?.revision ?? 0) - (original?.revision ?? 0);
  if (changed && (!memory || boundary < 0 || revisionDelta < 1 || revisionDelta > snapshot.summaryCalls || revisionDelta > boundary + 1 || memory.basedOnSessionRevision !== snapshot.sessionRevision)) return fail();
  const expected = history.slice(boundary + 1).flatMap(pair => [`w${pair.ordinal}-user`, `w${pair.ordinal}-assistant`]);
  if (JSON.stringify(snapshot.includedMessageIds) !== JSON.stringify(expected)) return fail();
  if (memory) for (const [key, role] of [["confirmedConstraints", "user"], ["openQuestions", "assistant"]] as const) {
    for (const fact of memory[key]) {
      if (original?.[key].some(item => item.text === fact.text && item.sourceMessageId === fact.sourceMessageId)) continue;
      const source = history.slice(0, boundary + 1).find(pair => `w${pair.ordinal}-${role}` === fact.sourceMessageId);
      if (!source || !(role === "user" ? source.message : source.reply).includes(fact.text)) return fail();
    }
  }
  return { memory, snapshot };
}
