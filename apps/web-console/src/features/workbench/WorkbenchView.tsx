import { SpacePromptFiles } from "../agent-spaces/SpacePromptFiles";
import { useWorkbenchSpace } from "../agent-spaces/use-workbench-space";
import { WorkbenchSpacePanel } from "../agent-spaces/WorkbenchSpacePanel";
import { WorkbenchAttachments } from "./WorkbenchAttachments";
import { useEffect, useId, useState, type ComponentProps } from "react";
import { PanelRightClose, PanelRightOpen } from "lucide-react";
import type { SessionDetail } from "../../api/index";
import { ChatSurface as ChatView } from "../chat/components/ChatSurface";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkbenchWorkflowDrawer } from "./WorkbenchWorkflowDrawer";
import { WorkbenchRunDrawer } from "./WorkbenchRunDrawer";
import { WorkbenchActivity } from "./WorkbenchActivity";
import { WorkbenchDesignDrawer } from "./WorkbenchDesignDrawer";
import type { useWorkbench } from "./use-workbench";

/** 首页装配主会话状态与已有 BeUI 消息组件，业务聊天仍使用原 ChatView。 */
export function WorkbenchView({ workbench: wb, active, onAgent, onOpenWorkflow, onSkill, onModels, workspaceId, ...workspace }: {
  workspaceId?: string;
  workbench: ReturnType<typeof useWorkbench>; active: boolean; onAgent: (id: string) => void;
  onOpenWorkflow: (id: string) => void; onSkill: (id: string) => void; onModels: () => void;
} & Pick<ComponentProps<typeof ChatView>, "workspaceName" | "workspaces" | "draftWorkspaceId" | "onWorkspaceChange">) {
  const spacePanelId = useId();
  const [spaceOpen, setSpaceOpen] = useState(true);
  const spaceName = active && workspaceId ? workspace.workspaceName : undefined;
  const spaceToggleLabel = spaceOpen ? "收起 Agent 空间" : "展开 Agent 空间";
  const [spaceTabs, setSpaceTabs] = useState<Record<string, "files" | "runs">>({});
  const [runId, setRunId] = useState<string>();
  const [taskId, setTaskId] = useState<string>();
  const dirty = wb.designDirty;
  const setDirty = wb.setDesignDirty;
  const [localError, setLocalError] = useState("");
  useEffect(() => { setLocalError(""); }, [wb.id]);
  const latestTurn = wb.session?.turns.at(-1);
  const turnNotice = latestTurn?.status === "cancelled" ? "本轮已停止。" : latestTurn?.error?.message;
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
  const hasSpaceRun = space.detail?.runs.some(run => run.sessionId === wb.id && run.turnId === latestTurn?.id);
  const task = wb.session?.tasks.find(task => task.id === taskId);
  const view: SessionDetail | null = wb.session ? {
    id: wb.session.id, createdAt: wb.session.createdAt, updatedAt: wb.session.updatedAt, busy: wb.busy, messageCount: wb.session.turns.length * 2, rounds: wb.session.history.totalTurns, agent: null,
    messages: wb.session.turns.flatMap(turn => [{ role: "user" as const, content: turn.message }, ...(turn.status === "running" ? [{ role: "assistant" as const, content: turn.partialReply ?? "", name: "streaming" }] : turn.reply ? [{ role: "assistant" as const, content: turn.reply }] : turn.partialReply ? [{ role: "assistant" as const, content: `未完成的回复：\n${turn.partialReply}` }] : [])]),
  } : null;
  async function send(message?: string) {
    if (dirty) { setLocalError("方案有未保存的手工修改，请先保存或撤销，再继续对话。"); return false; }
    setLocalError("");
    if (!fileRun) return wb.send(message);
    if (fileHint || !space.version) return false;
    let sessionId = wb.id;
    const accepted = await wb.send(message, { versionId: space.version.versionId, inputIds: space.selection.inputIds }, id => {
      sessionId = id;
      space.carrySelection(id);
    });
    if (accepted) {
      space.clearFiles(sessionId);
      setSpaceTabs(previous => ({ ...previous, [`${workspaceId ?? ""}:${sessionId ?? "draft"}`]: "runs" }));
    }
    return accepted;
  }
  function openDesign(id: string) { if (dirty) { setLocalError("请先保存或撤销当前方案的手工修改。"); return; } setRunId(undefined); setTaskId(id); }
  return <>
    <ChatView {...workspace} agents={[]} selectedAgentId="" onConfig={() => {}} title="Orbit 主助手"
      sending={latestTurn?.status === "running"} onStop={() => void wb.stop()} notice={wb.uncertain ? "本轮提交结果暂未确认，正在查询；不会自动重发。" : wb.notice || turnNotice || ""}
      activeSession={view} activeSessionId={wb.id ?? wb.session?.id ?? null} draft={wb.draft} isBusy={Boolean(wb.busy)} loading={wb.loading || wb.posting}
      error={localError || wb.error || null} textareaRef={wb.textareaRef} onDraftChange={wb.setDraft} onSend={async () => { await send(); }}
      onTask={(kind, request) => { if (kind === "builder") wb.setDraft(request || "我想设计一个 Workflow，请先和我确认输入、角色、步骤和产物。"); else wb.setDraft(request || "我想设计一个 Agent，请先和我确认用途、职责与偏好。"); }} onBootstrap={() => void wb.refresh()}
      sendLabel={fileRun ? "运行任务" : undefined} submitDisabled={space.saving || Boolean(fileHint)} showPromptActions={!fileRun}
      promptPlaceholder={fileRun ? "例如，按照地区汇总销售额" : workspaceId ? "输入消息，或从空间选择文件运行任务" : undefined}
      spacePanel={spaceName ? <WorkbenchSpacePanel key={workspaceId} id={spacePanelId} name={spaceName} space={space} sessionId={wb.id}
        busy={Boolean(wb.busy)} tab={tab} hidden={!spaceOpen} onTabChange={pickSpaceTab} /> : undefined}
      headerActions={<>
        <Button variant="ghost" size="sm" className="shrink-0 whitespace-nowrap" onClick={onModels}>模型配置</Button>
        {spaceName ? <Button variant="ghost" size="icon" className="shrink-0" aria-controls={spacePanelId} aria-expanded={spaceOpen}
          aria-label={spaceToggleLabel} title={spaceToggleLabel} onClick={() => setSpaceOpen(open => !open)}>
          {spaceOpen ? <PanelRightClose size={16} aria-hidden="true" /> : <PanelRightOpen size={16} aria-hidden="true" />}
        </Button> : null}
      </>}
      inputExtras={fileRun ? <SpacePromptFiles files={space.files} inputIds={space.selection.inputIds} hint={fileHint} disabled={Boolean(wb.busy || space.saving)} onRemove={space.toggleFile} />
        : <WorkbenchAttachments sessionId={wb.id} sequence={wb.session?.lastSequence ?? 0} busy={Boolean(wb.busy || dirty)} ensureSession={wb.ensureSession} onUploaded={wb.attachToDraft} />}
      beforeMessages={wb.session?.history.nextBefore !== undefined ? <Button variant="ghost" size="sm" disabled={wb.loading} onClick={() => void wb.loadEarlier()}>加载更早回合</Button> : null}
      afterMessages={wb.session ? <WorkbenchActivity onSpaceRun={hasSpaceRun ? () => { setSpaceOpen(true); pickSpaceTab("runs"); } : undefined} session={wb.session} onDesign={openDesign} onAgent={id => { if (dirty) { setLocalError("请先保存或撤销方案的手工修改。"); return; } onAgent(id); }} onSkill={id => { if (dirty) { setLocalError("请先保存或撤销方案的手工修改。"); return; } onSkill(id); }} onWorkflow={id => { if (dirty) { setLocalError("请先保存或撤销方案的手工修改。"); return; } onOpenWorkflow(id); }} onRun={id => { if (dirty) { setLocalError("请先保存或撤销方案的手工修改。"); return; } setTaskId(undefined); setRunId(id); }} /> : null} />
    {runId && wb.session?.resources.some(resource => resource.type === "run" && resource.id === runId) ? <WorkbenchRunDrawer key={runId} runId={runId} active={active} onClose={() => setRunId(undefined)} /> : null}
    {task?.designSessionId && task.kind === "workflow-design" ? <WorkbenchWorkflowDrawer key={task.designSessionId} designSessionId={task.designSessionId} active={active} busy={Boolean(wb.busy)} sequence={wb.session?.lastSequence ?? 0} onDirtyChange={setDirty}
      onClose={() => { setTaskId(undefined); setDirty(false); }} onSave={() => wb.send(`请读取流程任务 ${task.id} 的最新设计修订；确认角色已固定且无待解问题后生成可编辑 Workflow 草稿，不发布、不运行。`)}
      onConfigureRole={roleId => wb.send(`请为流程任务 ${task.id} 的角色 ${roleId} 开启配置子任务，读取真实角色需求，先设计并和我确认，不保存卡片、不试跑。`)} onOpen={id => { setTaskId(undefined); onOpenWorkflow(id); }} /> : null}
    {task?.designSessionId && task.kind === "agent-design" ? <WorkbenchDesignDrawer key={task.designSessionId} designSessionId={task.designSessionId} active={active} busy={Boolean(wb.busy)} sequence={wb.session?.lastSequence ?? 0} onDirtyChange={setDirty}
      onClose={() => { setTaskId(undefined); setDirty(false); }} onSaveToAgent={() => wb.send(`请先读取本会话配置任务 ${task.id} 的最新方案，再按其 revision 保存到 Agent 卡片，保留全部偏好与技能，不重新创建另一份方案。`)} onOpenAgent={id => { setTaskId(undefined); onAgent(id); }} /> : null}
  </>;
}
