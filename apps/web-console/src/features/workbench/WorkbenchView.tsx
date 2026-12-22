import { DraftFileCard, WorkbenchFilePicker, WorkbenchMessageFiles } from "./WorkbenchMessageFiles";
import { WorkbenchAttachments } from "./WorkbenchAttachments";
import { useEffect, useState } from "react";
import { WORKBENCH_FILE_LIMITS, type WorkbenchFile, type WorkbenchTurn } from "@orbit/runtime-contracts";
import type { SessionDetail } from "../../api/index";
import { ChatSurface as ChatView } from "../chat/components/ChatSurface";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkbenchWorkflowDrawer } from "./WorkbenchWorkflowDrawer";
import { WorkbenchWorkflowDraftPanel } from "./WorkbenchWorkflowDraftPanel";
import { WorkbenchRunDrawer } from "./WorkbenchRunDrawer";
import { WorkbenchToolCalls } from "./WorkbenchToolCalls";
import { WorkbenchActivity } from "./WorkbenchActivity";
import { WorkbenchDesignDrawer } from "./WorkbenchDesignDrawer";
import type { useWorkbench } from "./use-workbench";
import "./workbench-workflow-panel.css";

/** 首页装配主会话状态与已有 BeUI 消息组件，业务聊天仍使用原 ChatView。 */
export function WorkbenchView({ workbench: wb, active, onAgent, onOpenWorkflow, onSkill }: {
  workbench: ReturnType<typeof useWorkbench>; active: boolean; onAgent: (id: string) => void;
  onOpenWorkflow: (id: string) => void; onSkill: (id: string) => void;
}) {
  const [runId, setRunId] = useState<string>();
  const [taskId, setTaskId] = useState<string>();
  const [workflowId, setWorkflowId] = useState<string>();
  const dirty = wb.designDirty;
  const setDirty = wb.setDesignDirty;
  const [localError, setLocalError] = useState("");
  useEffect(() => { setLocalError(""); setTaskId(undefined); setRunId(undefined); setWorkflowId(undefined); }, [wb.id]);
  const task = wb.session?.tasks.find(task => task.id === taskId);
  const sessionModel = wb.session?.modelId;
  const models = wb.catalog.models.map(model => ({ value: model.reference, label: model.name }));
  // 老会话可能绑定已从可选目录移除的模型修订。
  if (sessionModel && !models.some(model => model.value === sessionModel)) {
    models.push({ value: sessionModel, label: "当前会话模型" });
  }
  const transcript = (wb.session?.turns ?? []).flatMap<{ key: string; message: SessionDetail["messages"][number]; turn?: WorkbenchTurn; files?: WorkbenchFile[] }>(turn => {
    const user = { role: "user" as const, content: turn.message };
    const reply = turn.status === "running"
      ? { role: "assistant" as const, content: turn.partialReply ?? "", name: "streaming" }
      : turn.reply || turn.partialReply
        ? { role: "assistant" as const, content: turn.reply ?? `未完成的回复：\n${turn.partialReply}` }
        : undefined;
    return reply
      ? [{ key: `${turn.id}:user`, message: user, files: turn.files }, { key: `${turn.id}:assistant`, message: reply, turn }]
      : [{ key: `${turn.id}:user`, message: user, turn, files: turn.files }];
  });
  const view: SessionDetail | null = wb.session ? {
    id: wb.session.id, createdAt: wb.session.createdAt, updatedAt: wb.session.updatedAt, busy: wb.busy, messageCount: wb.session.turns.length * 2, rounds: wb.session.history.totalTurns, agent: null,
    messages: transcript.map(item => item.message),
  } : null;
  async function send(message?: string) {
    if (dirty) { setLocalError("方案有未保存的手工修改，请先保存或撤销，再继续对话。"); return false; }
    setLocalError(""); return wb.send(message);
  }
  function openResult(open: () => void) {
    if (dirty) { setLocalError("请先保存或撤销方案的手工修改。"); return; }
    open();
  }
  function openDesign(id: string) { openResult(() => { setRunId(undefined); setWorkflowId(undefined); setTaskId(id); }); }
  function openWorkflow(id: string) { openResult(() => { setRunId(undefined); setTaskId(undefined); setWorkflowId(id); }); }
  function askAgent(prefix: string) {
    wb.setDraft(previous => previous.startsWith(prefix) ? previous : prefix + previous);
    wb.textareaRef.current?.focus();
  }
  return <>
    <div className="workbench-layout"><div className="workbench-chat">
    <ChatView agents={[]} selectedAgentId="" onConfig={() => {}} showConfig={false} plainAssistantReplies title="Orbit 主助手"
      sending={Boolean(wb.busy)} onStop={() => void wb.stop()} notice={wb.uncertain ? "本轮提交结果暂未确认，正在查询；不会自动重发。" : wb.notice}
      activeSession={view} activeSessionId={wb.id ?? wb.session?.id ?? null} draft={wb.draft} isBusy={Boolean(wb.busy)} loading={wb.loading || wb.posting}
      error={localError || wb.error || null} textareaRef={wb.textareaRef} onDraftChange={wb.setDraft} onSend={async () => { await send(); }}
      onTask={(kind, request) => { if (kind === "builder") wb.setDraft(request || "我想设计一个 Workflow，请先和我确认输入、角色、步骤和产物。"); else wb.setDraft(request || "我想设计一个 Agent，请先和我确认用途、职责与偏好。"); }} onBootstrap={() => void wb.refresh()}
      promptControls={{
        models, model: wb.modelId, modelDisabled: Boolean(wb.id || wb.posting), onModelChange: wb.setModelId,
        leadingAction: <>
          <WorkbenchFilePicker disabled={Boolean(wb.busy || wb.loading || dirty)} onFiles={wb.addDraftFiles} />
          {!models.length && !wb.id ? <span className="text-xs text-muted-foreground">请在设置中添加模型</span> : null}
        </>,
        allowEmptySubmit: wb.draftFiles.length > 0,
        attachments: wb.draftFiles.length ? <ul aria-label="待发送附件" className="mb-1 grid max-h-36 grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-1.5 overflow-y-auto px-1 py-1">
          {wb.draftFiles.map((file, index) => <DraftFileCard key={`${file.name}-${file.lastModified}-${index}`} file={file} disabled={Boolean(wb.busy)} onRemove={() => wb.removeDraftFile(index)} />)}
        </ul> : null,
        onPaste: event => {
          const files = Array.from(event.clipboardData.files);
          const text = event.clipboardData.getData("text/plain");
          if (files.length || text.length > WORKBENCH_FILE_LIMITS.pasteThreshold) {
            event.preventDefault();
            wb.addDraftFiles(files.length ? files : [new File([text], "粘贴文本.txt", { type: "text/plain" })]);
          }
        },
        onDragOver: event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); },
        onDrop: event => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault(); wb.addDraftFiles(Array.from(event.dataTransfer.files));
        },
      }}
      inputExtras={<WorkbenchAttachments sessionId={wb.id} sequence={wb.session?.lastSequence ?? 0} busy={Boolean(wb.busy || dirty)} ensureSession={wb.ensureSession} onUploaded={wb.attachToDraft} />}
      beforeMessages={wb.session?.history.nextBefore !== undefined ? <Button variant="ghost" size="sm" disabled={wb.loading} onClick={() => void wb.loadEarlier()}>加载更早回合</Button> : null}
      messageKey={index => transcript[index]!.key}
      renderUserFiles={index => {
        const files = transcript[index]?.files;
        return files?.length && wb.session ? <WorkbenchMessageFiles files={files} sessionId={wb.session.id} /> : null;
      }}
      pendingReplyLabel={index => {
        const progress = transcript[index]?.turn?.progress;
        return progress && progress.summary.calls > 0 && progress.generation.calls === 0 ? "正在压缩上下文…" : undefined;
      }}
      renderBeforeReply={index => {
        const turn = transcript[index]?.turn;
        if (!turn || !wb.session) return null;
        const operations = wb.session.operations.filter(operation => operation.turnId === turn.id);
        return <WorkbenchToolCalls operations={operations} running={turn.status === "running"} ordinal={turn.ordinal} />;
      }}
      renderAfterMessage={index => {
        const turn = transcript[index]?.turn;
        const session = wb.session;
        if (!turn || !session) return null;
        return <WorkbenchActivity key={turn.id} session={session} turn={turn} active={active} onDesign={openDesign}
          onAgent={id => openResult(() => onAgent(id))} onSkill={id => openResult(() => onSkill(id))}
          onWorkflow={openWorkflow}
          onRun={id => openResult(() => { setTaskId(undefined); setWorkflowId(undefined); setRunId(id); })} />;
      }} />
    </div>
    {active && workflowId ? <WorkbenchWorkflowDraftPanel key={workflowId} id={workflowId} busy={Boolean(wb.busy)} sequence={wb.session?.lastSequence ?? 0} onDirtyChange={setDirty}
      onClose={() => setWorkflowId(undefined)} onOpenCanvas={() => onOpenWorkflow(workflowId)}
      onAskAgent={() => askAgent(`请调整当前 Workflow 草稿 ${workflowId}。我想修改：`)} /> : null}
    {active && task?.designSessionId && task.kind === "workflow-design" ? <WorkbenchWorkflowDrawer key={task.designSessionId} designSessionId={task.designSessionId} busy={Boolean(wb.busy)} sequence={wb.session?.lastSequence ?? 0} onDirtyChange={setDirty}
      onClose={() => { setTaskId(undefined); setDirty(false); }} onSave={() => wb.send(`请读取流程任务 ${task.id} 的最新设计修订；确认角色已固定且无待解问题后生成可编辑 Workflow 草稿，不发布、不运行。`)}
      onConfigureRole={roleId => wb.send(`请为流程任务 ${task.id} 的角色 ${roleId} 开启配置子任务，读取真实角色需求，先设计并和我确认，不保存卡片、不试跑。`)} onOpen={id => { setTaskId(undefined); setWorkflowId(id); }}
      onAskAgent={() => askAgent(`请调整当前 Workflow 设计任务 ${task.id} 的方案。我想修改：`)} /> : null}
    </div>
    {runId && wb.session?.resources.some(resource => resource.type === "run" && resource.id === runId) ? <WorkbenchRunDrawer key={runId} runId={runId} active={active} onClose={() => setRunId(undefined)} /> : null}
    {task?.designSessionId && task.kind === "agent-design" ? <WorkbenchDesignDrawer key={task.designSessionId} designSessionId={task.designSessionId} active={active} busy={Boolean(wb.busy)} sequence={wb.session?.lastSequence ?? 0} onDirtyChange={setDirty}
      onClose={() => { setTaskId(undefined); setDirty(false); }} onSaveToAgent={() => wb.send(`请先读取本会话配置任务 ${task.id} 的最新方案，再按其 revision 保存到 Agent 卡片，保留全部偏好与技能，不重新创建另一份方案。`)} onOpenAgent={id => { setTaskId(undefined); onAgent(id); }} /> : null}
  </>;
}
