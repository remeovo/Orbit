import { WorkbenchAttachments } from "./WorkbenchAttachments";
import { useEffect, useState, type ComponentProps } from "react";
import type { SessionDetail } from "../../api/index";
import { ChatSurface as ChatView } from "../chat/components/ChatSurface";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkbenchWorkflowDrawer } from "./WorkbenchWorkflowDrawer";
import { WorkbenchRunDrawer } from "./WorkbenchRunDrawer";
import { WorkbenchActivity } from "./WorkbenchActivity";
import { WorkbenchDesignDrawer } from "./WorkbenchDesignDrawer";
import type { useWorkbench } from "./use-workbench";

/** 首页装配主会话状态与已有 BeUI 消息组件，业务聊天仍使用原 ChatView。 */
export function WorkbenchView({ workbench: wb, active, onAgent, onOpenWorkflow, onSkill, onModels, ...workspace }: {
  workbench: ReturnType<typeof useWorkbench>; active: boolean; onAgent: (id: string) => void;
  onOpenWorkflow: (id: string) => void; onSkill: (id: string) => void; onModels: () => void;
} & Pick<ComponentProps<typeof ChatView>, "workspaceName" | "workspaces" | "draftWorkspaceId" | "onWorkspaceChange" | "publicSpace" | "onTogglePublicSpace">) {
  const [runId, setRunId] = useState<string>();
  const [taskId, setTaskId] = useState<string>();
  const dirty = wb.designDirty;
  const setDirty = wb.setDesignDirty;
  const [localError, setLocalError] = useState("");
  useEffect(() => { setLocalError(""); }, [wb.id]);
  const latestTurn = wb.session?.turns.at(-1);
  const turnNotice = latestTurn?.status === "cancelled" ? "本轮已停止。" : latestTurn?.error?.message;
  const task = wb.session?.tasks.find(task => task.id === taskId);
  const view: SessionDetail | null = wb.session ? {
    id: wb.session.id, createdAt: wb.session.createdAt, updatedAt: wb.session.updatedAt, busy: wb.busy, messageCount: wb.session.turns.length * 2, rounds: wb.session.history.totalTurns, agent: null,
    messages: wb.session.turns.flatMap(turn => [{ role: "user" as const, content: turn.message }, ...(turn.status === "running" ? [{ role: "assistant" as const, content: turn.partialReply ?? "", name: "streaming" }] : turn.reply ? [{ role: "assistant" as const, content: turn.reply }] : turn.partialReply ? [{ role: "assistant" as const, content: `未完成的回复：\n${turn.partialReply}` }] : [])]),
  } : null;
  async function send(message?: string) {
    if (dirty) { setLocalError("方案有未保存的手工修改，请先保存或撤销，再继续对话。"); return false; }
    setLocalError(""); return wb.send(message);
  }
  function openDesign(id: string) { if (dirty) { setLocalError("请先保存或撤销当前方案的手工修改。"); return; } setRunId(undefined); setTaskId(id); }
  return <>
    <ChatView {...workspace} agents={[]} selectedAgentId="" onConfig={() => {}} title="Orbit 主助手"
      sending={latestTurn?.status === "running"} onStop={() => void wb.stop()} notice={wb.uncertain ? "本轮提交结果暂未确认，正在查询；不会自动重发。" : wb.notice || turnNotice || ""}
      activeSession={view} activeSessionId={wb.id ?? wb.session?.id ?? null} draft={wb.draft} isBusy={Boolean(wb.busy)} loading={wb.loading || wb.posting}
      error={localError || wb.error || null} textareaRef={wb.textareaRef} onDraftChange={wb.setDraft} onSend={async () => { await send(); }}
      onTask={(kind, request) => { if (kind === "builder") wb.setDraft(request || "我想设计一个 Workflow，请先和我确认输入、角色、步骤和产物。"); else wb.setDraft(request || "我想设计一个 Agent，请先和我确认用途、职责与偏好。"); }} onBootstrap={() => void wb.refresh()}
      headerActions={<div className="flex max-w-[55vw] items-center gap-2"><WorkspaceSelect aria-label="主助手模型" value={wb.modelId} disabled={Boolean(wb.session || wb.posting)} onValueChange={wb.setModelId}><option value="">选择主助手模型</option>{wb.catalog.models.map(model => <option key={model.reference} value={model.reference}>{model.name}</option>)}</WorkspaceSelect>{<Button variant="ghost" size="sm" onClick={onModels}>模型配置</Button>}</div>}
      inputExtras={<WorkbenchAttachments sessionId={wb.id} sequence={wb.session?.lastSequence ?? 0} busy={Boolean(wb.busy || dirty)} ensureSession={wb.ensureSession} onUploaded={wb.attachToDraft} />}
      beforeMessages={wb.session?.history.nextBefore !== undefined ? <Button variant="ghost" size="sm" disabled={wb.loading} onClick={() => void wb.loadEarlier()}>加载更早回合</Button> : null}
      afterMessages={wb.session ? <WorkbenchActivity session={wb.session} onDesign={openDesign} onAgent={id => { if (dirty) { setLocalError("请先保存或撤销方案的手工修改。"); return; } onAgent(id); }} onSkill={id => { if (dirty) { setLocalError("请先保存或撤销方案的手工修改。"); return; } onSkill(id); }} onWorkflow={id => { if (dirty) { setLocalError("请先保存或撤销方案的手工修改。"); return; } onOpenWorkflow(id); }} onRun={id => { if (dirty) { setLocalError("请先保存或撤销方案的手工修改。"); return; } setTaskId(undefined); setRunId(id); }} /> : null} />
    {runId && wb.session?.resources.some(resource => resource.type === "run" && resource.id === runId) ? <WorkbenchRunDrawer key={runId} runId={runId} active={active} onClose={() => setRunId(undefined)} /> : null}
    {task?.designSessionId && task.kind === "workflow-design" ? <WorkbenchWorkflowDrawer key={task.designSessionId} designSessionId={task.designSessionId} active={active} busy={Boolean(wb.busy)} sequence={wb.session?.lastSequence ?? 0} onDirtyChange={setDirty}
      onClose={() => { setTaskId(undefined); setDirty(false); }} onSave={() => wb.send(`请读取流程任务 ${task.id} 的最新设计修订；确认角色已固定且无待解问题后生成可编辑 Workflow 草稿，不发布、不运行。`)}
      onConfigureRole={roleId => wb.send(`请为流程任务 ${task.id} 的角色 ${roleId} 开启配置子任务，读取真实角色需求，先设计并和我确认，不保存卡片、不试跑。`)} onOpen={id => { setTaskId(undefined); onOpenWorkflow(id); }} /> : null}
    {task?.designSessionId && task.kind === "agent-design" ? <WorkbenchDesignDrawer key={task.designSessionId} designSessionId={task.designSessionId} active={active} busy={Boolean(wb.busy)} sequence={wb.session?.lastSequence ?? 0} onDirtyChange={setDirty}
      onClose={() => { setTaskId(undefined); setDirty(false); }} onSaveToAgent={() => wb.send(`请先读取本会话配置任务 ${task.id} 的最新方案，再按其 revision 保存到 Agent 卡片，保留全部偏好与技能，不重新创建另一份方案。`)} onOpenAgent={id => { setTaskId(undefined); onAgent(id); }} /> : null}
  </>;
}
