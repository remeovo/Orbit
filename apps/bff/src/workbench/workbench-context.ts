import { parseBuilderMemory, parseBuilderContextSnapshot, type WorkbenchSession, type WorkbenchTurn, type WorkbenchRuntimeInput, type WorkbenchRuntimeEvent } from "@orbit/runtime-contracts";
import { WorkbenchError } from "./workbench.errors.js";

/** 从权威完整记录构建增量历史，UI 分页和失败回合不会导致摘要游标跳过成功原文。 */
export function workbenchHistory(session: WorkbenchSession, turns: WorkbenchTurn[], active: WorkbenchTurn): WorkbenchRuntimeInput["history"] {
  const completed = turns.filter(turn => turn.ordinal < active.ordinal && turn.status === "succeeded" && turn.reply);
  const covered = session.memory?.coveredThroughMessageId;
  const index = covered ? completed.findIndex(turn => `w${turn.ordinal}-assistant` === covered) : -1;
  if (covered && index < 0) throw new WorkbenchError("WORKBENCH_CONTEXT_INVALID", "记忆游标不属于成功历史，原文仍保留。");
  return completed.slice(index + 1).map(({ ordinal, message, reply }) => ({ ordinal, message, reply: reply! }));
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
  if (!snapshot.summaryCalls && JSON.stringify(memory) !== JSON.stringify(original)) return fail();
  const boundary = memory && memory.coveredThroughMessageId !== original?.coveredThroughMessageId
    ? history.findIndex(pair => `w${pair.ordinal}-assistant` === memory.coveredThroughMessageId) : -1;
  if (snapshot.summaryCalls && (!memory || boundary < 0 || memory.revision !== (original?.revision ?? 0) + snapshot.summaryCalls || memory.basedOnSessionRevision !== snapshot.sessionRevision)) return fail();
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
