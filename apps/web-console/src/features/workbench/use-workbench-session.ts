import { useEffect, useRef, useState } from "react";
import type { WorkbenchCreateInput, WorkbenchOperation, WorkbenchSessionView, WorkbenchTurn } from "@orbit/runtime-contracts";
import { workbenchApi as api } from "../../api/workbench";
import { getErrorMessage } from "../../lib/errors/error-factory";

function mergeTurns(older: WorkbenchTurn[], newer: WorkbenchTurn[]) {
  return [...new Map([...older, ...newer].map(turn => [turn.id, turn])).values()].sort((a, b) => a.ordinal - b.ordinal);
}

function mergeOperations(older: WorkbenchOperation[], newer: WorkbenchOperation[]) {
  return [...new Map([...older, ...newer].map(operation => [operation.id, operation])).values()];
}

/** 主会话查询与恢复状态。只读恢复不会发送消息；首页执行在主 Agent 接通后再装配。 */
export function useWorkbenchSession(sessionId?: string) {
  const [session, setSession] = useState<WorkbenchSessionView>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const current = useRef<WorkbenchSessionView>();
  const generation = useRef(0);

  function publish(next: WorkbenchSessionView | undefined) { current.current = next; setSession(next); }
  function accept(next: WorkbenchSessionView) {
    const previous = current.current;
    if (previous?.id === next.id) {
      if (next.lastSequence < previous.lastSequence || next.revision < previous.revision) return;
      const olderLoaded = (previous.turns[0]?.ordinal ?? Infinity) < (next.turns[0]?.ordinal ?? Infinity);
      publish({ ...next, turns: mergeTurns(previous.turns, next.turns), operations: mergeOperations(previous.operations, next.operations), history: olderLoaded ? { ...next.history, nextBefore: previous.history.nextBefore } : next.history });
    } else publish(next);
  }
  async function select(id?: string) {
    const token = ++generation.current;
    publish(undefined); setError(""); setLoading(Boolean(id));
    if (!id) return;
    try {
      const next = await api.get(id);
      if (token === generation.current) {
        if (next.id !== id || next.type !== "workbench") throw new Error("主会话响应不匹配。");
        accept(next);
      }
    } catch (cause) { if (token === generation.current) setError(getErrorMessage(cause)); }
    finally { if (token === generation.current) setLoading(false); }
  }
  async function create(input: WorkbenchCreateInput) {
    const token = ++generation.current;
    publish(undefined); setError(""); setLoading(true);
    try { const next = await api.create(input); if (token === generation.current) { accept(next); return next; } }
    catch (cause) { if (token === generation.current) setError(getErrorMessage(cause)); }
    finally { if (token === generation.current) setLoading(false); }
  }
  async function query(work: (view: WorkbenchSessionView) => Promise<WorkbenchSessionView | undefined>) {
    const view = current.current;
    if (!view) return;
    const token = ++generation.current;
    setLoading(true); setError("");
    try {
      const next = await work(view);
      if (token !== generation.current) return;
      if (next && (next.id !== view.id || next.type !== "workbench")) throw new Error("主会话响应不匹配。");
      if (next) accept(next); else publish(undefined);
    } catch (cause) { if (token === generation.current) setError(getErrorMessage(cause)); }
    finally { if (token === generation.current) setLoading(false); }
  }
  const reload = () => query(view => api.get(view.id));
  const loadEarlier = () => query(async view => {
    const before = view.history.nextBefore;
    if (before === undefined) return view;
    const page = await api.history(view.id, before);
    if (page.items.some(turn => turn.sessionId !== view.id || turn.ordinal >= before)) throw new Error("主会话历史范围不匹配。");
    return { ...view, turns: mergeTurns(page.items, view.turns), operations: mergeOperations(page.operations ?? [], view.operations), history: { totalTurns: page.totalTurns, nextBefore: page.nextBefore } };
  });
  const replay = () => query(async view => {
    let after = view.lastSequence;
    let target: number | undefined;
    // 固定本次回放的上界，新增事件留待下次查询，避免活跃会话使分页永不结束。
    do {
      const page = await api.events(view.id, after);
      target ??= page.lastSequence;
      for (const event of page.items) {
        if (event.sessionId !== view.id || event.sequence !== after + 1) throw new Error("主会话事件序号不连续，请刷新。");
        after = event.sequence;
      }
      if (page.lastSequence < after || (after < target && page.nextAfter !== after)) throw new Error("主会话事件分页不完整，请刷新。");
      if (!page.items.length && after < target) throw new Error("主会话事件缺失，请刷新。");
    } while (after < target);
    // 服务端投影为权威；前端不根据回复文本或部分事件猜测任务与资源的最终状态。
    return api.get(view.id);
  });
  const stop = () => query(async view => {
    const turn = view.turns.find(item => item.status === "running");
    if (turn) await api.cancel(view.id, turn.id);
    return api.get(view.id);
  });
  const changeLifecycle = (lifecycle: WorkbenchSessionView["lifecycle"]) => query(async view => {
    await api.lifecycle(view, lifecycle);
    return lifecycle === "deleted" ? undefined : api.get(view.id);
  });

  useEffect(() => { void select(sessionId); return () => { generation.current++; }; }, [sessionId]);
  return { session, loading, error, select, create, reload, loadEarlier, replay, stop, changeLifecycle };
}
