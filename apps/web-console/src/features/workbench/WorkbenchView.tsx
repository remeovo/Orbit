import { workspaceAssistantMessages as messages } from "../../features/settings/lib/workspace-messages";
import { useMessages } from "../../components/beui/lib/i18n";
import { SpacePromptFiles } from "../agent-spaces/SpacePromptFiles";
import { useWorkbenchSpace } from "../agent-spaces/use-workbench-space";
import { WorkbenchSpacePanel } from "../agent-spaces/WorkbenchSpacePanel";
import { WorkbenchAttachments } from "./WorkbenchAttachments";
import { useEffect, useId, useState, type ComponentProps } from "react";
import { WORKBENCH_FILE_LIMITS, type WorkbenchAttachment, type WorkbenchFile, type WorkbenchTurn } from "@orbit/runtime-contracts";
import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { DraftFileCard, WorkbenchFilePicker, WorkbenchMessageFiles } from "./WorkbenchMessageFiles";
import type { SessionDetail } from "../../api/index";
import { ChatSurface as ChatView } from "../chat/components/ChatSurface";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkbenchWorkflowDrawer } from "./WorkbenchWorkflowDrawer";
import { WorkbenchWorkflowDraftPanel } from "./WorkbenchWorkflowDraftPanel";
import { WorkbenchWorkflowImportPanel } from "./WorkbenchWorkflowImportPanel";
import { WorkbenchRunDrawer } from "./WorkbenchRunDrawer";
import { WorkbenchToolCalls } from "./WorkbenchToolCalls";
import { WorkbenchActivity } from "./WorkbenchActivity";
import { WorkbenchDesignDrawer } from "./WorkbenchDesignDrawer";
import type { useWorkbench } from "./use-workbench";
import "./workbench-workflow-panel.css";

/** 首页装配主会话状态与已有 BeUI 消息组件，业务聊天仍使用原 ChatView。 */
export function WorkbenchView({ workbench: wb, active, onAgent, onOpenWorkflow, onSkill, onModels, workspaceId, ...workspace }: {
  workspaceId?: string;
  workbench: ReturnType<typeof useWorkbench>; active: boolean; onAgent: (id: string) => void;
  onOpenWorkflow: (id: string) => void; onSkill: (id: string) => void; onModels: () => void;
} & Pick<ComponentProps<typeof ChatView>, "workspaceName" | "workspaces" | "draftWorkspaceId" | "onWorkspaceChange">) {
  const t = useMessages("workspaceAssistant", messages);
  const spacePanelId = useId();
  const [spaceOpen, setSpaceOpen] = useState(true);
  const spaceName = active && workspaceId ? workspace.workspaceName : undefined;
  const spaceToggleLabel = spaceOpen ? t("collapseSpace") : t("expandSpace");
  const [spaceTabs, setSpaceTabs] = useState<Record<string, "files" | "runs">>({});
  const [runId, setRunId] = useState<string>();
  const [taskId, setTaskId] = useState<string>();
  const [workflowId, setWorkflowId] = useState<string>();
  const [attachment, setAttachment] = useState<Extract<WorkbenchAttachment, { kind: "workflow" }>>();
  const previewAttachment = attachment?.sessionId === wb.id ? attachment : undefined;
  const dirty = wb.designDirty;
  const setDirty = wb.setDesignDirty;
  const [localError, setLocalError] = useState("");
  useEffect(() => { setLocalError(""); setTaskId(undefined); setRunId(undefined); setWorkflowId(undefined); }, [wb.id]);
  const latestTurn = wb.session?.turns.at(-1);
  const turnNotice = latestTurn?.status === "cancelled" ? t("cancelled") : latestTurn?.error?.message;
  const space = useWorkbenchSpace(active ? workspaceId : undefined, wb.id, latestTurn?.status === "running");
  const tabKey = `${workspaceId ?? ""}:${wb.id ?? "draft"}`;
  const tab = spaceTabs[tabKey] ?? (latestTurn?.spaceRun ? "runs" : "files");
  const pickSpaceTab = (value: "files" | "runs") => setSpaceTabs(previous => ({ ...previous, [tabKey]: value }));
  const fileRun = Boolean(workspaceId && space.selection.inputIds.length);
  const fileHint = !fileRun ? "" : space.saving || !space.detail ? "正在加载本轮文件…"
    : space.selection.inputIds.some(id => !space.files.some(file => file.id === id)) ? "本轮有文件已不可用，请移除后重试。"
    : !space.version ? "在「文件」页加入或选择一个运行 Agent。"
    : !wb.modelId ? "请先在「模型配置」中添加可用模型。"
    : wb.draft.trim().length > 500 ? "文件任务最多 500 字，请缩短任务描述。"
    : !wb.draft.trim() ? "输入你想如何处理这些文件，再点「运行任务」。" : "";
  const task = wb.session?.tasks.find(task => task.id === taskId);
  const sessionModel = wb.session?.modelId;
  const models = wb.catalog.models.map(model => ({ value: model.reference, label: model.name }));
  // 老会话可能绑定已从可选目录移除的模型修订。
  if (sessionModel && !models.some(model => model.value === sessionModel)) {
    models.push({ value: sessionModel, label: t("currentModel") });
  }
  const transcript = (wb.session?.turns ?? []).flatMap<{ key: string; message: SessionDetail["messages"][number]; turn?: WorkbenchTurn; files?: WorkbenchFile[] }>(turn => {
    const user = { role: "user" as const, content: turn.message };
    const reply = turn.status === "running"
      ? { role: "assistant" as const, content: turn.partialReply ?? "", name: "streaming" }
      : turn.reply || turn.partialReply
        ? { role: "assistant" as const, content: turn.reply ?? `${t("partial")}\n${turn.partialReply}` }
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
    setLocalError("");
    if (!fileRun) return wb.send(message);
    if (fileHint || !space.version) return false;
    let sessionId = wb.id;
    const accepted = await wb.send(message, { spaceRun: { versionId: space.version.versionId, inputIds: space.selection.inputIds }, onCreated: id => {
      sessionId = id;
      space.carrySelection(id);
    } });
    if (accepted) {
      space.clearFiles(sessionId);
      setSpaceTabs(previous => ({ ...previous, [`${workspaceId ?? ""}:${sessionId ?? "draft"}`]: "runs" }));
    }
    return accepted;
  }
  function openResult(open: () => void) {
    if (dirty) { setLocalError("请先保存或撤销方案的手工修改。"); return; }
    open();
  }
  function openDesign(id: string) { openResult(() => { setAttachment(undefined); setRunId(undefined); setWorkflowId(undefined); setTaskId(id); }); }
  function openWorkflow(id: string) { openResult(() => { setAttachment(undefined); setRunId(undefined); setTaskId(undefined); setWorkflowId(id); }); }
  function openPreview(item: NonNullable<typeof attachment>) { openResult(() => { setRunId(undefined); setTaskId(undefined); setWorkflowId(undefined); setAttachment(item); }); }
  function askAgent(prefix: string) {
    wb.setDraft(previous => previous.startsWith(prefix) ? previous : prefix + previous);
    wb.textareaRef.current?.focus();
  }
  const workflowPanel = active && previewAttachment ? <WorkbenchWorkflowImportPanel key={previewAttachment.id} attachment={previewAttachment} busy={Boolean(wb.busy || wb.posting)} sequence={wb.session?.lastSequence ?? 0}
      onClose={() => setAttachment(undefined)} onOpenDraft={openWorkflow}
      onImport={() => wb.send(`我确认导入当前会话的 Workflow 附件 ${previewAttachment.id}。使用 import_workflow_attachment 将它保存为可编辑草稿。`)} />
    : active && workflowId ? <WorkbenchWorkflowDraftPanel key={workflowId} id={workflowId} busy={Boolean(wb.busy)} sequence={wb.session?.lastSequence ?? 0} onDirtyChange={setDirty}
      onClose={() => setWorkflowId(undefined)} onOpenCanvas={() => onOpenWorkflow(workflowId)}
      onAskAgent={() => askAgent(`请调整当前 Workflow 草稿 ${workflowId}。我想修改：`)} /> : active && task?.designSessionId && task.kind === "workflow-design" ? <WorkbenchWorkflowDrawer key={task.designSessionId} designSessionId={task.designSessionId} busy={Boolean(wb.busy || wb.posting)} sequence={wb.session?.lastSequence ?? 0} onDirtyChange={setDirty}
      onClose={() => { setTaskId(undefined); setDirty(false); }} onSave={revision => wb.send("生成可编辑 Workflow 草稿", { saveWorkflowDraft: { taskId: task.id, revision } })}
      onConfigureRole={roleId => wb.send(`请为流程任务 ${task.id} 的角色 ${roleId} 开启配置子任务，读取真实角色需求，先设计并和我确认，不保存卡片、不试跑。`)} onOpen={id => { setTaskId(undefined); setWorkflowId(id); }}
      onAskAgent={() => askAgent(`请调整当前 Workflow 设计任务 ${task.id} 的方案。我想修改：`)} /> : null;
  return <>
    <div className="workbench-layout"><div className="workbench-chat">
    <ChatView {...workspace} agents={[]} selectedAgentId="" onConfig={() => {}} showConfig={false} plainAssistantReplies title={t("assistant")}
      sending={Boolean(wb.busy)} onStop={() => void wb.stop()} notice={wb.uncertain ? t("pending") : wb.notice || turnNotice || ""}
      activeSession={view} activeSessionId={wb.id ?? wb.session?.id ?? null} draft={wb.draft} isBusy={Boolean(wb.busy)} loading={wb.loading || wb.posting}
      error={localError || wb.error || null} textareaRef={wb.textareaRef} onDraftChange={wb.setDraft} onSend={async () => { await send(); }}
      onTask={(kind, request) => { if (kind === "builder") wb.setDraft(request || "我想设计一个 Workflow，请先和我确认输入、角色、步骤和产物。"); else wb.setDraft(request || "我想设计一个 Agent，请先和我确认用途、职责与偏好。"); }} onBootstrap={() => void wb.refresh()}
      sendLabel={fileRun ? t("runTask") : undefined} submitDisabled={space.saving || Boolean(fileHint)} showPromptActions={!fileRun}
      promptPlaceholder={fileRun ? t("filePrompt") : workspaceId ? t("spacePrompt") : undefined}
      spacePanel={spaceName ? workflowPanel ?? <WorkbenchSpacePanel key={workspaceId} id={spacePanelId} name={spaceName} space={space} sessionId={wb.id}
        busy={Boolean(wb.busy)} tab={tab} hidden={!spaceOpen} onTabChange={pickSpaceTab} /> : undefined}
      headerActions={<>
        <Button variant="ghost" size="sm" className="shrink-0 whitespace-nowrap" onClick={onModels}>{t("models")}</Button>
        {spaceName && !workflowPanel ? <Button variant="ghost" size="icon" className="shrink-0" aria-controls={spacePanelId} aria-expanded={spaceOpen}
          aria-label={spaceToggleLabel} title={spaceToggleLabel} onClick={() => setSpaceOpen(open => !open)}>
          {spaceOpen ? <PanelRightClose size={16} aria-hidden="true" /> : <PanelRightOpen size={16} aria-hidden="true" />}
        </Button> : null}
      </>}
      promptControls={{
        models, model: wb.modelId, modelDisabled: Boolean(wb.id || wb.posting || fileRun), onModelChange: wb.setModelId,
        ...(!fileRun ? {
          leadingAction: <>
            <WorkbenchFilePicker disabled={Boolean(wb.busy || wb.loading || dirty)} onFiles={wb.addDraftFiles} />
            {!models.length && !wb.id ? <span className="text-xs text-muted-foreground">{t("configure")}</span> : null}
          </>,
          allowEmptySubmit: wb.draftFiles.length > 0,
          attachments: wb.draftFiles.length ? <ul aria-label={t("attachments")} className="mb-1 grid max-h-36 grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-1.5 overflow-y-auto px-1 py-1">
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
        } : {}),
      }}
      inputExtras={fileRun ? <SpacePromptFiles files={space.files} inputIds={space.selection.inputIds} hint={fileHint} disabled={Boolean(wb.busy || space.saving)} onRemove={space.toggleFile} />
        : <WorkbenchAttachments sessionId={wb.id} sequence={wb.session?.lastSequence ?? 0} busy={Boolean(wb.busy || dirty)} ensureSession={wb.ensureSession}
            onUploaded={item => { wb.attachToDraft(item); if (item.kind === "workflow") openPreview(item); }} onPreview={openPreview}
            onRemoved={id => setAttachment(current => current?.id === id ? undefined : current)} />}
      beforeMessages={wb.session?.history.nextBefore !== undefined ? <Button variant="ghost" size="sm" disabled={wb.loading} onClick={() => void wb.loadEarlier()}>{t("older")}</Button> : null}
      messageKey={index => transcript[index]!.key}
      renderUserFiles={index => {
        const files = transcript[index]?.files;
        return files?.length && wb.session ? <WorkbenchMessageFiles files={files} sessionId={wb.session.id} /> : null;
      }}
      pendingReplyLabel={index => {
        const progress = transcript[index]?.turn?.progress;
        return progress && progress.summary.calls > 0 && progress.generation.calls === 0 ? t("compressing") : undefined;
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
        const hasSpaceRun = space.detail?.runs.some(run => run.sessionId === wb.id && run.turnId === turn.id);
        return <WorkbenchActivity key={turn.id} session={session} turn={turn} active={active} onDesign={openDesign}
          onAgent={id => openResult(() => onAgent(id))} onSkill={id => openResult(() => onSkill(id))}
          onSpaceRun={hasSpaceRun ? () => openResult(() => { setAttachment(undefined); setWorkflowId(undefined); setTaskId(undefined); setRunId(undefined); setSpaceOpen(true); pickSpaceTab("runs"); }) : undefined}
          onWorkflow={openWorkflow}
          onRun={id => openResult(() => { setAttachment(undefined); setTaskId(undefined); setWorkflowId(undefined); setRunId(id); })} />;
      }} />
    </div>
    {!spaceName ? workflowPanel : null}

    </div>
    {runId && wb.session?.resources.some(resource => resource.type === "run" && resource.id === runId) ? <WorkbenchRunDrawer key={runId} runId={runId} active={active} onClose={() => setRunId(undefined)}
      replayDisabled={Boolean(wb.busy || wb.posting || dirty)}
      onReplay={wb.session.operations.some(operation => operation.tool === "run_workflow" && operation.resources.some(resource => resource.type === "run" && resource.id === runId))
        ? () => { void wb.send(`按原输入复跑运行 ${runId}`, { replayWorkflowRun: runId }).then(accepted => { if (accepted) setRunId(current => current === runId ? undefined : current); }); }
        : undefined} /> : null}
    {task?.designSessionId && task.kind === "agent-design" ? <WorkbenchDesignDrawer key={task.designSessionId} designSessionId={task.designSessionId} active={active} busy={Boolean(wb.busy)} sequence={wb.session?.lastSequence ?? 0} onDirtyChange={setDirty}
      onClose={() => { setTaskId(undefined); setDirty(false); }} onSaveToAgent={() => wb.send(`请先读取本会话配置任务 ${task.id} 的最新方案，再按其 revision 保存到 Agent 卡片，保留全部偏好与技能，不重新创建另一份方案。`)} onOpenAgent={id => { setTaskId(undefined); onAgent(id); }} /> : null}
  </>;
}
