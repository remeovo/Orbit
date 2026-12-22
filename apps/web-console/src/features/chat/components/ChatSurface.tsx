import { workspaceChatMessages as defaults } from "../../../features/settings/lib/workspace-messages";
import { useMessages } from "../../../components/beui/lib/i18n";
import type { AgentSpace } from "@orbit/runtime-contracts";
import { ChatWorkspaceMenu } from "../../agent-spaces/ChatWorkspaceMenu";
import type { ReactNode, RefObject } from "react";
import { Bot, Settings2, User, Workflow } from "lucide-react";
import { AgentActivity } from "../../../components/beui/components/agents/agent-activity";
import { ThinkingShimmer } from "../../../components/beui/components/agents/loading-states/thinking-shimmer";
import { Message, MessageAvatar, MessageContent, MessageGroup, MessageHeader, MessageScroller } from "../../../components/beui/components/agents/message";
import { MessageBubble, MessageBubbleContent } from "../../../components/beui/components/agents/message-bubble";
import { PromptInput, type PromptInputProps } from "../../../components/beui/components/agents/prompt-input";
import { StreamingResponse } from "../../../components/beui/components/agents/streaming-response";
import { Button } from "../../../components/beui/components/motion/button/base";
import { WorkspaceSidebarTrigger } from "../../../components/layout/WorkspaceSidebarTrigger";
import { MessageBody } from "./MessageBody";
import { ErrorNotice } from "../../../components/feedback/ErrorNotice";
import type { AgentProfile, SessionDetail } from "../../../api/index";
import "../chat.css";

/** 将 Orbit 会话和发送控件接入 BeUI Chat App 的消息、滚动和输入组件。 */
export function ChatSurface({
  agents, selectedAgentId, onConfig, sending, onStop, notice, activeSession, activeSessionId, draft, isBusy,
  loading, error, textareaRef, onDraftChange, onSend, onTask, onBootstrap,
  workspaceName, workspaces, draftWorkspaceId, onWorkspaceChange, spacePanel, showSidebarTrigger = true, title, headerActions, beforeMessages, afterMessages, inputExtras, sendLabel, submitDisabled, promptPlaceholder, showPromptActions = true,
  pendingReplyLabel, renderUserFiles, renderBeforeReply, renderAfterMessage, messageKey, promptControls, showConfig = true, plainAssistantReplies = false,
}: {
  renderAfterMessage?: (index: number) => ReactNode;
  showConfig?: boolean;
  /** 将助手正文和工具记录放在同一列，不占用头像和署名的空间。 */
  plainAssistantReplies?: boolean;
  renderUserFiles?: (index: number) => ReactNode;
  pendingReplyLabel?: (index: number) => string | undefined;
  renderBeforeReply?: (index: number) => ReactNode;
  messageKey?: (index: number) => string;
  promptControls?: Pick<PromptInputProps, "models" | "model" | "modelDisabled" | "onModelChange" | "leadingAction" | "attachments" | "allowEmptySubmit" | "onPaste" | "onDrop" | "onDragOver">;
  agents: AgentProfile[];
  selectedAgentId: string;
  onConfig: (agent: AgentProfile) => void;
  spacePanel?: ReactNode;
  showSidebarTrigger?: boolean;
  sendLabel?: string;
  submitDisabled?: boolean;
  promptPlaceholder?: string;
  showPromptActions?: boolean;
  title?: string;
  headerActions?: ReactNode;
  beforeMessages?: ReactNode;
  afterMessages?: ReactNode;
  inputExtras?: ReactNode;
  sending: boolean;
  onStop: () => void;
  notice: string;
  activeSession: SessionDetail | null;
  activeSessionId: string | null;
  draft: string;
  isBusy: boolean;
  loading: boolean;
  error: string | null;
  textareaRef: RefObject<HTMLTextAreaElement>;
  onDraftChange: (value: string) => void;
  onSend: (agent: AgentProfile | null) => Promise<void>;
  workspaceName?: string;
  workspaces?: AgentSpace[];
  draftWorkspaceId?: string;
  onWorkspaceChange?: (id: string | undefined) => void;
  onTask: (task: "agent" | "builder", request: string) => void;
  onBootstrap: () => void;
}) {
  const t = useMessages("workspaceChat", defaults);
  const actions = [
    { value: "agent", label: t("buildAgent"), icon: <Bot size={16} /> },
    { value: "builder", label: t("buildWorkflow"), icon: <Workflow size={16} /> },
  ];
  const selectedAgent = agents.find(agent => agent.id === selectedAgentId) ?? null;
  const configurableAgent = activeSessionId ? agents.find(agent => agent.id === activeSession?.agent?.id) : selectedAgent;
  const name = activeSession ? activeSession.agent?.name ?? "Orbit" : selectedAgent?.name ?? "Orbit";
  const welcomeTitle = workspaceName || name === "Orbit" ? (
    <>{t("welcomeBefore")} <span className="underline decoration-2 underline-offset-[0.2em] [text-decoration-skip-ink:none]">{workspaceName ?? "Orbit"}</span>{t("welcomeAfter")}</>
  ) : t("welcomeAgent", { name });
  const messages = activeSession?.messages ?? [];
  const empty = !activeSessionId || (activeSession && messages.length === 0);

  return (
    <section className="orbit-chat-surface flex h-full min-h-0 min-w-0 flex-col" data-view="chat" aria-label={t("chat")}>
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-border px-5">
        <div className="flex min-w-0 items-center gap-3">
          {showSidebarTrigger ? <WorkspaceSidebarTrigger /> : null}
          <p className="shrink-0 text-sm font-medium text-foreground">{draftWorkspaceId && !activeSessionId ? "Orbit" : title ?? name}</p>
          {!activeSessionId && !!workspaces?.length ? <ChatWorkspaceMenu workspaces={workspaces}
            workspaceId={draftWorkspaceId} workspaceName={workspaceName} disabled={isBusy || sending || loading}
            onChange={onWorkspaceChange} />
            : workspaceName ? <p className="truncate text-sm text-muted-foreground" title={workspaceName}>{workspaceName}</p> : null}
        </div>
        <div className="flex min-w-0 items-center gap-1">
          {headerActions}
          {showConfig && configurableAgent ? <Button variant="ghost" size="icon" aria-label={t("agentSettings")} title={t("agentSettings")}
            onClick={() => onConfig(configurableAgent)}><Settings2 size={16} aria-hidden="true" /></Button> : null}

        </div>
      </header>
      <div className="orbit-chat-layout relative flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <MessageScroller
            key={activeSessionId ?? "new"}
            label={t("messages")}
            busy={isBusy}
            navigation="rail"
            viewportProps={empty ? undefined : { tabIndex: 0 }}
            className="min-h-0 flex-1"
            viewportClassName="px-3 py-5 sm:px-5"
            contentClassName={`mx-auto min-h-full w-full max-w-3xl${empty ? " grid place-items-center px-4 text-center" : ""}`}
            labels={{ jumpToLatest: t("latest"), navigationLabel: t("navigation") }}
          >
            {beforeMessages}
            {empty ? (
              <h1 className="text-xl font-medium tracking-tight text-foreground sm:text-2xl">
                {welcomeTitle}
              </h1>
            ) : !activeSession && !error ? <p className="text-sm text-muted-foreground" role="status">{t("loading")}</p> : null}
            {!empty && messages.length > 0 ? <MessageGroup spacing="default" className="orbit-chat-messages">
              {messages.map((message, index) => {
                const user = message.role === "user";
                const tool = message.role === "tool";
                const streaming = message.role === "assistant" && message.name === "streaming" && isBusy;
                const author = user ? t("you") : message.name && message.name !== "streaming" ? message.name : name;
                const text = message.content?.trim() ? message.content : "";
                const beforeReply = renderBeforeReply?.(index);
                const plainReply = plainAssistantReplies && !user;
                return (
                  <Message key={messageKey?.(index) ?? `${message.role}-${index}`} from={user ? "user" : "assistant"} aria-label={author}>
                    {!plainReply ? <MessageAvatar>{user ? <User /> : <Bot />}</MessageAvatar> : null}
                    <MessageContent>
                      {!plainReply ? <MessageHeader>{author}</MessageHeader> : null}
                      <div className={`grid min-w-0 grid-cols-[minmax(0,1fr)] ${plainReply ? "w-full gap-2" : "w-fit max-w-[82%] gap-1.5"}`}>
                        {!user ? beforeReply : null}
                        {tool ? (
                          <AgentActivity summary={message.name || t("tool")} status="complete"
                            items={[{ id: String(index), type: "trace", kind: "run", label: message.name || t("tool"), detail: <pre>{message.content}</pre> }]} />
                        ) : streaming && !text ? (
                          <span role="status"><ThinkingShimmer>{pendingReplyLabel?.(index) ?? t("generating")}</ThinkingShimmer></span>
                        ) : (
                          <MessageBubble variant={user ? "solid" : plainReply ? "ghost" : "soft"}>
                            <MessageBubbleContent className="w-full max-w-none">
                              {user ? <MessageBody message={message} /> : (
                                <StreamingResponse status={streaming ? "streaming" : "complete"} copyText={text} announce={false}
                                  labels={{ copy: t("copy"), copied: t("copied"), helpful: t("helpful"), notHelpful: t("notHelpful") }}>
                                  {message.name && message.name !== "streaming" && !text
                                    ? <p>{t("delegated", { name: author })}</p> : <MessageBody message={message} />}
                                </StreamingResponse>
                              )}
                            </MessageBubbleContent>
                          </MessageBubble>
                        )}
                        {user ? renderUserFiles?.(index) : null}
                        {user ? beforeReply : null}
                        {renderAfterMessage?.(index)}
                      </div>
                    </MessageContent>
                  </Message>
                );
              })}
            </MessageGroup> : null}
            {afterMessages}
          </MessageScroller>
          <div className="mx-auto w-full max-w-[calc(var(--container-3xl)+2.5rem)] shrink-0 px-4 pb-4 pt-3 sm:px-5">
            {notice ? <p className="mb-2 text-sm text-muted-foreground" role="status">{notice}</p> : null}
            {error ? <ErrorNotice message={error} onRetry={onBootstrap} actionLabel={t("retry")} /> : null}
            {inputExtras}
            <PromptInput
              {...promptControls}
              className={sendLabel ? "orbit-chat-prompt orbit-chat-prompt-file-task" : "orbit-chat-prompt"}
              inputRef={textareaRef}
              value={draft}
              onValueChange={onDraftChange}
              onSubmit={() => onSend(selectedAgent)}
              actions={showPromptActions ? actions : undefined}
              onAction={action => {
                if (action === "agent" || action === "builder") onTask(action, draft);
              }}
              aria-label={t("message")}
              placeholder={promptPlaceholder ?? t("placeholder")}
              submitDisabled={submitDisabled}
              showSendLabel={Boolean(sendLabel)}
              disabled={!sending && (loading || isBusy)}
              readOnly={sending}
              loading={sending}
              onStop={onStop}
              minRows={3}
              maxRows={4}
              labels={{ addToPrompt: t("more"), chooseModel: t("model"), send: sendLabel ?? t("send"), stop: t("stop") }}
            />
          </div>
        </div>
        {spacePanel}
      </div>
    </section>
  );
}
